// ProviderRegistry: merges the active card sources into one queue and routes the owner's answers.
//
// Queue / bots (unchanged behaviour from the two-source server):
// - Sources are read in registration order (Orca first, then the inbox); bots with the same name merge.
// - A source that fails is a 502 `<id>_unavailable` only when no other source has anything to show
//   (no cards for /api/queue, no bots for /api/bots). Otherwise the deck keeps working and the failure
//   is reported in `errors` as "<id>: <message>".
// Answers: the source whose ownsCard(cardId) matches takes it; with none, the fallback source (Orca)
// does, so unknown ids keep their old 409 unknown_card. A matching source that is off is a 403
// `<id>_disabled`. Every answer is recorded in the history (sources that keep their own, the inbox,
// are read from there) and announced on the live stream.
// Idempotency: an answer may carry a client-generated `requestId`. Its outcome is kept in an
// OutcomeStore (and durably in the history file), so a retry of a delivered action replays the saved
// result instead of sending twice, a concurrent duplicate waits for the first, and a key reused for
// another card or endpoint is refused (409 request_id_conflict). `outcome()` backs GET /api/outcome.

import { answerLabelOf, attachmentOnlyCommentText, buildDecisionMessage, checkClarify, checkDecisionShape, DispatchError } from "../card-core";
import { isMarkdownAttachment } from "../../shared/question-gate";
import { attachmentView, parseAttachmentIds, resolveAttachmentIds, type ChatAttachmentStore } from "../chat-attachments";
import { clarifySummary, HistoryStore } from "../history";
import { buildClarifySnapshot, buildCommentSnapshot, buildDecisionSnapshot } from "../history-detail";
import { compareHistoryNewestFirst, type HistoryMediaSource, type HistoryMediaStore } from "../history-media";
import { mergeBots } from "../inbox";
import type { ChatAttachment } from "../../shared/agent-chat";
import { MAX_ANSWERS } from "../../shared/answer";
import { REQUEST_ID_RE } from "../../shared/types";
import type { ActionKind, BotStatus, Card, ClarifyPayload, CommentPayload, DecisionPayload, DispatchResult, HistoryCardSnapshot, HistoryRecord, MediaAsset, OutcomeResponse } from "../../shared/types";
import { OutcomeStore } from "../outcome-store";
import { readExpectedTarget, verifyTarget } from "../target-guard";
import type { ClarifyOutcome, FingerprintOptions, ProviderChangeEvent, ProviderQueue, QueueOptions, QueueProvider } from "./types";

/** Summary of a decision for the history: the chosen labels (and the note). */
export function decisionSummary(card: Card | null, p: DecisionPayload): string {
  if (card) {
    try {
      const note = checkDecisionShape(p);
      const built = buildDecisionMessage(card, p, note);
      const labels = built.answers.map(answerLabelOf).join(" / ");
      if (labels) return note ? `${labels} — ${note}` : labels;
    } catch {
      /* fall through to the raw payload */
    }
  }
  return p.answers ? `${p.answers.length} answer(s)` : String(p.direction ?? "");
}

/** `requestId` of an answer payload: null when absent; 400 `bad_request_id` when malformed. */
export function readRequestId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const v = (payload as Record<string, unknown>).requestId;
  if (v === undefined) return null;
  return checkRequestId(v);
}

/** Validates a request id (any type) against REQUEST_ID_RE; 400 `bad_request_id` otherwise. */
export function checkRequestId(v: unknown): string {
  if (typeof v !== "string" || !REQUEST_ID_RE.test(v)) {
    throw new DispatchError("bad_request_id", "requestId must be 8-64 characters of A-Z, a-z, 0-9, '_' or '-'", 400);
  }
  return v;
}

const SEND_UNKNOWN_MESSAGE = "the send may already have reached the bot; it was not repeated (check the item before answering again)";

/** What a replay returns instead of running the action again. */
type Lookup = { result: DispatchResult } | { wait: Promise<unknown> } | null;

export interface RegistryOptions {
  /** Answers on unmatched card ids go here (default: the first registered source). */
  fallbackId?: string;
  history: HistoryStore;
  log?: (msg: string) => void;
  /** Injected in tests (bounds / TTL / clock). */
  outcomes?: OutcomeStore;
  /** Shared attachment store for card comments (disk in live mode, memory-only in demo mode). */
  attachments?: ChatAttachmentStore | null;
  /** Keeps the media of the newest answered questions per bot (Item #445); null/undefined = off. */
  historyMedia?: HistoryMediaStore | null;
  /** Maps a card media item to a validated file (or a static demo url) for historyMedia. */
  historyMediaSource?: (asset: MediaAsset) => HistoryMediaSource | null;
}

export class ProviderRegistry {
  readonly providers: QueueProvider[];
  readonly history: HistoryStore;
  readonly outcomes: OutcomeStore;
  private attachments: ChatAttachmentStore | null;
  readonly historyMedia: HistoryMediaStore | null;
  private historyMediaSource: (asset: MediaAsset) => HistoryMediaSource | null;
  private fallbackId: string | undefined;
  private log: (msg: string) => void;
  private listeners = new Set<(e: ProviderChangeEvent) => void>();

  constructor(providers: QueueProvider[], opts: RegistryOptions) {
    this.providers = providers;
    this.history = opts.history;
    this.outcomes = opts.outcomes ?? new OutcomeStore();
    this.attachments = opts.attachments ?? null;
    this.historyMedia = opts.historyMedia ?? null;
    this.historyMediaSource = opts.historyMediaSource ?? (() => null);
    this.fallbackId = opts.fallbackId ?? providers[0]?.id;
    this.log = opts.log ?? (() => {});
    for (const p of providers) if (p.enabled && p.onChange) p.onChange((e) => this.emit(e));
  }

  get(id: string): QueueProvider | undefined {
    return this.providers.find((p) => p.id === id);
  }

  get active(): QueueProvider[] {
    return this.providers.filter((p) => p.enabled);
  }

  // ---- live changes --------------------------------------------------------

  subscribe(cb: (e: ProviderChangeEvent) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  emit(e: ProviderChangeEvent): void {
    for (const cb of [...this.listeners]) {
      try {
        cb(e);
      } catch (err) {
        this.log(`[events] listener failed: ${(err as Error).message.slice(0, 120)}`);
      }
    }
  }

  /** True when some active source has no push channel and must be polled for the live stream. */
  get needsPolling(): boolean {
    return this.active.some((p) => typeof p.fingerprint === "function");
  }

  /**
   * Combined fingerprint of the polled sources (a failing source contributes its error state).
   * `light`: background-only poll (no stream open) that skips data only the open page shows.
   */
  async fingerprint(opts?: FingerprintOptions): Promise<string> {
    const parts: string[] = [];
    for (const p of this.active) {
      if (!p.fingerprint) continue;
      try {
        parts.push(`${p.id}=${await p.fingerprint(opts)}`);
      } catch {
        parts.push(`${p.id}=error`);
      }
    }
    return parts.join("|");
  }

  // ---- queue / bots --------------------------------------------------------

  async fetchQueue(route = "/api/queue", opts?: QueueOptions): Promise<Required<ProviderQueue>> {
    const results = await Promise.all(
      this.active.map(async (p) => {
        try {
          return { p, ok: true as const, q: await p.fetchQueue(opts) };
        } catch (e) {
          return { p, ok: false as const, msg: (e as Error).message.slice(0, 300) };
        }
      }),
    );
    const shown = results.reduce((n, r) => n + (r.ok ? r.q.cards.length : 0), 0);
    const failed = results.filter((r) => !r.ok);
    if (failed.length && shown === 0) {
      const f = failed[0]! as { p: QueueProvider; msg: string };
      this.log(`[${f.p.id}] ${route} -> 502: ${f.msg}`);
      throw new DispatchError(`${f.p.id}_unavailable`, f.msg, 502);
    }
    let bots: BotStatus[] = [];
    const cards: Card[] = [];
    const errors: string[] = [];
    let awaitingBot = 0;
    for (const r of results) {
      if (r.ok) {
        bots = mergeBots(bots, r.q.bots);
        cards.push(...r.q.cards);
        errors.push(...r.q.errors);
        awaitingBot += r.q.awaitingBot ?? 0;
      } else {
        this.log(`[${r.p.id}] ${route} degraded (other cards still served): ${r.msg}`);
        errors.push(`${r.p.id}: ${r.msg}`);
        awaitingBot += r.p.awaitingBot ?? 0;
      }
    }
    return { bots, cards, errors, awaitingBot };
  }

  async fetchBots(route = "/api/bots"): Promise<{ bots: BotStatus[]; errors: string[] }> {
    const results = await Promise.all(
      this.active.map(async (p) => {
        try {
          const r = p.fetchBots ? await p.fetchBots() : { bots: (await p.fetchQueue()).bots };
          return { p, ok: true as const, bots: r.bots, errors: r.errors ?? [] };
        } catch (e) {
          return { p, ok: false as const, msg: (e as Error).message.slice(0, 300) };
        }
      }),
    );
    const shown = results.reduce((n, r) => n + (r.ok ? r.bots.length : 0), 0);
    const failed = results.filter((r) => !r.ok);
    if (failed.length && shown === 0) {
      const f = failed[0]! as { p: QueueProvider; msg: string };
      this.log(`[${f.p.id}] ${route} -> 502: ${f.msg}`);
      throw new DispatchError(`${f.p.id}_unavailable`, f.msg, 502);
    }
    let bots: BotStatus[] = [];
    const errors: string[] = [];
    for (const r of results) {
      if (r.ok) {
        bots = mergeBots(bots, r.bots);
        errors.push(...r.errors);
      } else {
        this.log(`[${r.p.id}] ${route} degraded (other agents still served): ${r.msg}`);
        errors.push(`${r.p.id}: ${r.msg}`);
      }
    }
    return { bots, errors };
  }

  // ---- answers -------------------------------------------------------------

  /** The enabled source that owns a card id; 403 `<id>_disabled` when that source is off. */
  route(cardId: unknown): QueueProvider {
    const id = typeof cardId === "string" ? cardId : "";
    const p = this.providers.find((x) => x.ownsCard(id)) ?? (this.fallbackId ? this.get(this.fallbackId) : undefined);
    if (!p) throw new DispatchError("unknown_card", "card is not in the current queue; refresh first", 409);
    if (!p.enabled) throw new DispatchError(`${p.id}_disabled`, p.disabledReason ?? `the ${p.name} provider is off on this server`, 403);
    return p;
  }

  private record(
    p: QueueProvider,
    card: Card | null,
    cardId: string,
    kind: HistoryRecord["kind"],
    summary: string,
    requestId: string | null,
    result: DispatchResult,
    snapshot?: HistoryCardSnapshot,
    attachments?: ChatAttachment[],
  ): void {
    if (p.ownsHistory) {
      // The source keeps its own history rows; a receipt still lets the key be confirmed after a restart.
      if (requestId) this.history.addReceipt({ requestId, cardId, action: kind as ActionKind, state: "sent", result });
      // Its history row id is the card id (`inbox:<id>`); its time is the row's own answeredAt, so media
      // retention orders answers exactly like the history list, even when answers run concurrently.
      this.keepMedia(cardId, card, p.settledAt?.(cardId));
      return;
    }
    const rec = this.history.add({
      cardId,
      source: p.historySource,
      agent: card?.botName ?? "",
      itemNumber: card?.itemNumber ?? 0,
      title: card?.title ?? "",
      kind,
      summary,
      ...(result.handling ? { handling: result.handling } : {}),
      ...(result.actionOutcome ? { actionOutcome: result.actionOutcome } : {}),
      ...(result.wakeTriggered !== undefined ? { wakeTriggered: result.wakeTriggered } : {}),
      ...(result.actionOutcome?.status === "executed" && card?.eventId && /^[A-Za-z0-9_-]+$/.test(card.eventId) ? { actionEventId: card.eventId } : {}),
      ...(p.historySource === "orca" && result.sent && !result.sandbox && card?.eventId && /^[A-Za-z0-9_-]+$/.test(card.eventId) && result.actionOutcome?.status !== "executed"
        ? { sentEventId: card.eventId }
        : {}),
      ...(result.onSelect ? { onSelect: result.onSelect } : {}),
      ...(requestId ? { requestId } : {}),
      ...(snapshot ? { snapshot } : {}),
      ...(attachments?.length ? { attachments } : {}),
    });
    this.keepMedia(rec.id, card, rec.answeredAt);
  }

  /** Keeps the answered card's media for the history in the background (never delays the answer). */
  private keepMedia(historyId: string, card: Card | null, answeredAt: number = Date.now()): void {
    if (!this.historyMedia || !card?.media?.length) return;
    void this.historyMedia.capture({ historyId, agent: card.botName, answeredAt, media: card.media }, this.historyMediaSource);
  }

  /** Adds kept media (or the expired count) to a history row. */
  withMedia(row: HistoryRecord): HistoryRecord {
    return this.historyMedia ? this.historyMedia.decorate(row) : row;
  }

  /**
   * Target integrity guard: when the client sent expected-target fields, the payload and the card the
   * source resolves for its id must match them, or the answer is refused (409) before dispatch.
   * The peek and the provider's own validation run in the same tick (no await in between).
   */
  private guard(p: QueueProvider, payload: DecisionPayload | ClarifyPayload | CommentPayload): Card | null {
    const expected = readExpectedTarget(payload);
    const card = p.peekCard ? p.peekCard(String(payload.cardId)) : undefined;
    if (card === null && expected) {
      const gone = p.goneReason?.(String(payload.cardId));
      if (gone) throw gone;
    }
    verifyTarget(payload, expected, card);
    return card ?? null;
  }

  /** Sources without push notifications announce their own answers on the live stream. */
  private announce(p: QueueProvider, reason: string): void {
    if (!p.onChange) this.emit({ type: "queue_changed", source: p.id, reason });
  }

  // ---- idempotency ---------------------------------------------------------

  private conflict(): DispatchError {
    return new DispatchError("request_id_conflict", "requestId was already used for another card or action; nothing was sent", 409);
  }

  /**
   * What an earlier request with the same key says about this one (synchronous: called before any
   * await so a concurrent duplicate always sees the first request's in-flight entry).
   */
  private lookup(requestId: string | null, action: ActionKind, cardId: string): Lookup {
    if (!requestId) return null;
    const e = this.outcomes.get(requestId);
    if (e) {
      if (e.cardId !== cardId || e.action !== action) throw this.conflict();
      switch (e.state) {
        case "sent":
          return e.result ? { result: e.result } : null;
        case "inflight":
          return e.inflightPromise ? { wait: e.inflightPromise } : null;
        case "rejected":
          throw new DispatchError(e.code ?? "stale_target", e.message ?? "the answer was refused; nothing was sent", e.status ?? 409);
        case "unknown_after_send":
          throw new DispatchError("send_unknown", e.message ?? SEND_UNKNOWN_MESSAGE, 504);
        case "failed":
          return null; // a definitive failure before sending: run again
      }
    }
    const persisted = this.history.findByRequestId(requestId);
    if (!persisted) return null;
    if (persisted.cardId !== cardId || persisted.action !== action) throw this.conflict();
    if (persisted.state === "unknown_after_send") throw new DispatchError("send_unknown", SEND_UNKNOWN_MESSAGE, 504);
    return { result: persisted.result ?? { ok: true, sent: true, sandbox: false, message: "送信済みです（再送はしていません）" } };
  }

  /** Runs an action under its key: in-flight while it runs, then sent / rejected / failed / unknown_after_send. */
  private async track<T extends { result: DispatchResult }>(
    requestId: string | null,
    action: ActionKind,
    cardId: string,
    run: (captureTarget: (provider: QueueProvider, card: Card | null) => void) => Promise<T>,
  ): Promise<T> {
    if (!requestId) return run(() => {});
    let sentEventId: string | undefined;
    const captureTarget = (provider: QueueProvider, card: Card | null): void => {
      if (provider.historySource === "orca" && typeof card?.eventId === "string" && /^[A-Za-z0-9_-]+$/.test(card.eventId)) {
        sentEventId = card.eventId;
      }
    };
    let settle!: { resolve: (v: T) => void; reject: (e: unknown) => void };
    const inflightPromise = new Promise<T>((resolve, reject) => {
      settle = { resolve, reject };
    });
    inflightPromise.catch(() => {}); // only joiners observe it; never an unhandled rejection
    this.outcomes.set(requestId, { cardId, action, state: "inflight", inflightPromise });
    try {
      const out = await run(captureTarget);
      this.outcomes.set(requestId, { cardId, action, state: "sent", result: out.result });
      settle.resolve(out);
      return out;
    } catch (e) {
      if (e instanceof DispatchError && e.code === "send_unknown") {
        this.outcomes.set(requestId, { cardId, action, state: "unknown_after_send", status: e.status, code: e.code, message: e.message });
        this.history.addReceipt({
          requestId,
          cardId,
          action,
          state: "unknown_after_send",
          ...(sentEventId ? { sentEventId } : {}),
        });
      } else if (e instanceof DispatchError && e.status === 409) {
        this.outcomes.set(requestId, { cardId, action, state: "rejected", status: e.status, code: e.code, message: e.message });
      } else {
        const de = e instanceof DispatchError ? e : null;
        this.outcomes.set(requestId, { cardId, action, state: "failed", status: de?.status ?? 500, code: de?.code ?? "internal", message: de ? de.message : "internal error" });
      }
      settle.reject(e);
      throw e;
    }
  }

  /** GET /api/outcome: the state of a key (memory first, then the history file); "unknown" when never seen. */
  outcome(requestId: string): OutcomeResponse {
    const key = checkRequestId(requestId);
    const e = this.outcomes.get(key);
    if (e) {
      const out: OutcomeResponse = { ok: true, state: e.state };
      if (e.result) out.result = e.result;
      if (e.status !== undefined) out.status = e.status;
      if (e.code !== undefined) out.code = e.code;
      if (e.message !== undefined) out.message = e.message;
      return out;
    }
    const persisted = this.history.findByRequestId(key);
    if (persisted) {
      return persisted.state === "sent"
        ? { ok: true, state: "sent", ...(persisted.result ? { result: persisted.result } : {}) }
        : { ok: true, state: "unknown_after_send", status: 504, code: "send_unknown", message: SEND_UNKNOWN_MESSAGE };
    }
    return { ok: true, state: "unknown" };
  }

  /** Collects & validates unique attachment IDs referenced across per-question comment answers. */
  private collectDecisionAttachmentIds(payload: DecisionPayload): string[] {
    if (!Array.isArray(payload.answers)) return [];
    if (payload.answers.length > MAX_ANSWERS) {
      throw new DispatchError("bad_answers", `answers must be an array of 1..${MAX_ANSWERS}`, 400);
    }
    const seen = new Set<string>();
    const out: string[] = [];
    for (const p of payload.answers) {
      if (!p || typeof p !== "object" || p.attachmentIds === undefined) continue;
      if (typeof p.comment !== "string") {
        throw new DispatchError("bad_attachments", "answer.attachmentIds is only allowed on comment answers", 400);
      }
      for (const id of parseAttachmentIds(p.attachmentIds)) {
        if (!seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
    }
    return out;
  }

  // ---- answers (with idempotency) -------------------------------------------

  async decide(payload: DecisionPayload): Promise<{ provider: QueueProvider; result: DispatchResult; replayed?: boolean }> {
    const requestId = readRequestId(payload);
    const attachmentIds = this.collectDecisionAttachmentIds(payload);
    const cardId = String(payload.cardId);
    const hit = this.lookup(requestId, "decide", cardId);
    if (hit && "wait" in hit) return { ...((await hit.wait) as { provider: QueueProvider; result: DispatchResult }), replayed: true };
    if (hit) return { provider: this.route(payload.cardId), result: { ...hit.result, replayed: true }, replayed: true };
    return this.track(requestId, "decide", cardId, async (captureTarget) => {
      const p = this.route(payload.cardId);
      const card = this.guard(p, payload);
      captureTarget(p, card);
      const resolvedAttachments = resolveAttachmentIds(attachmentIds, this.attachments);
      const result = await p.decide(payload, resolvedAttachments);
      if (result.ok) {
        if (attachmentIds.length > 0) this.attachments?.markReferenced(attachmentIds);
        const publicAttachments = resolvedAttachments.length
          ? resolvedAttachments.map((a) => attachmentView(a, "/api/comment/attachment"))
          : undefined;
        this.record(
          p,
          card,
          cardId,
          "decide",
          decisionSummary(card, payload),
          requestId,
          result,
          buildDecisionSnapshot(card, payload, publicAttachments),
          publicAttachments,
        );
        this.announce(p, "decide");
      }
      return { provider: p, result };
    });
  }

  async clarify(payload: ClarifyPayload): Promise<{ provider: QueueProvider; replayed?: boolean } & ClarifyOutcome> {
    const requestId = readRequestId(payload);
    const cardId = String(payload.cardId);
    const attachmentIds = parseAttachmentIds(payload.attachmentIds);
    const hit = this.lookup(requestId, "clarify", cardId);
    if (hit && "wait" in hit) return { ...((await hit.wait) as { provider: QueueProvider } & ClarifyOutcome), replayed: true };
    if (hit) {
      const p = this.route(payload.cardId);
      return { provider: p, result: { ...hit.result, replayed: true }, request: checkClarify(payload), card: p.peekCard?.(cardId) ?? null, replayed: true };
    }
    return this.track(requestId, "clarify", cardId, async (captureTarget) => {
      const p = this.route(payload.cardId);
      const peeked = this.guard(p, payload);
      captureTarget(p, peeked);
      const attachments = resolveAttachmentIds(attachmentIds, this.attachments);
      if (attachments.some(({ name, mime }) => isMarkdownAttachment({ path: name, mime }))) {
        throw new DispatchError("markdown_attachment", "attachmentIds cannot include Markdown files", 400);
      }
      const out = await p.clarify(payload, attachments);
      if (out.result.ok) {
        if (attachmentIds.length) this.attachments?.markReferenced(attachmentIds);
        const files = attachments.map((a) => attachmentView(a, "/api/comment/attachment"));
        const snapCard = out.card ?? peeked;
        this.record(p, snapCard, cardId, "clarify", clarifySummary(out.request), requestId, out.result, buildClarifySnapshot(snapCard, payload, out.request, files), files);
        this.announce(p, "clarify");
      }
      return { provider: p, ...out };
    });
  }

  async comment(payload: CommentPayload): Promise<{ provider: QueueProvider; result: DispatchResult; replayed?: boolean }> {
    const requestId = readRequestId(payload);
    const attachmentIds = parseAttachmentIds(payload.attachmentIds);
    const cardId = String(payload.cardId);
    const hit = this.lookup(requestId, "comment", cardId);
    if (hit && "wait" in hit) return { ...((await hit.wait) as { provider: QueueProvider; result: DispatchResult }), replayed: true };
    if (hit) return { provider: this.route(payload.cardId), result: { ...hit.result, replayed: true }, replayed: true };
    return this.track(requestId, "comment", cardId, async (captureTarget) => {
      const p = this.route(payload.cardId);
      const card = this.guard(p, payload);
      captureTarget(p, card);
      const resolvedAttachments = resolveAttachmentIds(attachmentIds, this.attachments);
      const result = await p.comment(payload, resolvedAttachments);
      if (result.ok) {
        if (attachmentIds.length > 0) this.attachments?.markReferenced(attachmentIds);
        const publicAttachments = resolvedAttachments.length
          ? resolvedAttachments.map((a) => attachmentView(a, "/api/comment/attachment"))
          : undefined;
        const chips = Array.isArray(payload.chips) ? payload.chips.filter((c) => typeof c === "string") : [];
        const parts = [...chips, String(payload.text ?? "")].filter((s) => s.trim());
        const summary = parts.length
          ? parts.join(" / ")
          : publicAttachments?.length
            ? attachmentOnlyCommentText(publicAttachments.length)
            : "";
        this.record(
          p,
          card,
          cardId,
          "comment",
          summary,
          requestId,
          result,
          buildCommentSnapshot(card, payload, publicAttachments),
          publicAttachments,
        );
        this.announce(p, "comment");
      }
      return { provider: p, result };
    });
  }

  // ---- history -------------------------------------------------------------

  /** Newest first, across the registry's own log and every source that keeps its own. */
  historyItems(limit: number, agent?: string, source?: HistoryRecord["source"]): HistoryRecord[] {
    // Filter before the page limit, even if the last 100 answers all belong to another bot.
    const scan = agent || source ? Number.MAX_SAFE_INTEGER : limit;
    const all = this.history.list(scan);
    for (const p of this.providers) if (p.ownsHistory && p.settledHistory) all.push(...p.settledHistory(scan));
    return all.filter(r => (!agent || r.agent === agent) && (!source || source === r.source))
      .sort(compareHistoryNewestFirst).slice(0, limit).map((r) => this.withMedia(r));
  }
}
