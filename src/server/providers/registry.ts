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

import { answerLabelOf, buildDecisionMessage, checkDecisionShape, DispatchError } from "../card-core";
import { clarifySummary, HistoryStore } from "../history";
import { mergeBots } from "../inbox";
import type { BotStatus, Card, ClarifyPayload, CommentPayload, DecisionPayload, DispatchResult, HistoryRecord } from "../../shared/types";
import { readExpectedTarget, verifyTarget } from "../target-guard";
import type { ClarifyOutcome, ProviderChangeEvent, ProviderQueue, QueueProvider } from "./types";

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

export interface RegistryOptions {
  /** Answers on unmatched card ids go here (default: the first registered source). */
  fallbackId?: string;
  history: HistoryStore;
  log?: (msg: string) => void;
}

export class ProviderRegistry {
  readonly providers: QueueProvider[];
  readonly history: HistoryStore;
  private fallbackId: string | undefined;
  private log: (msg: string) => void;
  private listeners = new Set<(e: ProviderChangeEvent) => void>();

  constructor(providers: QueueProvider[], opts: RegistryOptions) {
    this.providers = providers;
    this.history = opts.history;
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

  /** Combined fingerprint of the polled sources (a failing source contributes its error state). */
  async fingerprint(): Promise<string> {
    const parts: string[] = [];
    for (const p of this.active) {
      if (!p.fingerprint) continue;
      try {
        parts.push(`${p.id}=${await p.fingerprint()}`);
      } catch {
        parts.push(`${p.id}=error`);
      }
    }
    return parts.join("|");
  }

  // ---- queue / bots --------------------------------------------------------

  async fetchQueue(route = "/api/queue"): Promise<Required<ProviderQueue>> {
    const results = await Promise.all(
      this.active.map(async (p) => {
        try {
          return { p, ok: true as const, q: await p.fetchQueue() };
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

  private record(p: QueueProvider, card: Card | null, cardId: string, kind: HistoryRecord["kind"], summary: string): void {
    if (p.ownsHistory) return;
    this.history.add({
      cardId,
      source: p.historySource,
      agent: card?.botName ?? "",
      itemNumber: card?.itemNumber ?? 0,
      title: card?.title ?? "",
      kind,
      summary,
    });
  }

  /**
   * Target integrity guard: when the client sent expected-target fields, the payload and the card the
   * source resolves for its id must match them, or the answer is refused (409) before dispatch.
   * The peek and the provider's own validation run in the same tick (no await in between).
   */
  private guard(p: QueueProvider, payload: DecisionPayload | ClarifyPayload | CommentPayload): Card | null {
    const expected = readExpectedTarget(payload);
    const card = p.peekCard ? p.peekCard(String(payload.cardId)) : undefined;
    verifyTarget(payload, expected, card);
    return card ?? null;
  }

  /** Sources without push notifications announce their own answers on the live stream. */
  private announce(p: QueueProvider, reason: string): void {
    if (!p.onChange) this.emit({ type: "queue_changed", source: p.id, reason });
  }

  async decide(payload: DecisionPayload): Promise<{ provider: QueueProvider; result: DispatchResult }> {
    const p = this.route(payload.cardId);
    const card = this.guard(p, payload);
    const result = await p.decide(payload);
    if (result.ok) {
      this.record(p, card, String(payload.cardId), "decide", decisionSummary(card, payload));
      this.announce(p, "decide");
    }
    return { provider: p, result };
  }

  async clarify(payload: ClarifyPayload): Promise<{ provider: QueueProvider } & ClarifyOutcome> {
    const p = this.route(payload.cardId);
    const peeked = this.guard(p, payload);
    const out = await p.clarify(payload);
    if (out.result.ok) {
      this.record(p, out.card ?? peeked, String(payload.cardId), "clarify", clarifySummary(out.request.reason, out.request.unknownTerms));
      this.announce(p, "clarify");
    }
    return { provider: p, ...out };
  }

  async comment(payload: CommentPayload): Promise<{ provider: QueueProvider; result: DispatchResult }> {
    const p = this.route(payload.cardId);
    const card = this.guard(p, payload);
    const result = await p.comment(payload);
    if (result.ok) {
      const chips = Array.isArray(payload.chips) ? payload.chips.filter((c) => typeof c === "string") : [];
      this.record(p, card, String(payload.cardId), "comment", [...chips, String(payload.text ?? "")].filter((s) => s.trim()).join(" / "));
      this.announce(p, "comment");
    }
    return { provider: p, result };
  }

  // ---- history -------------------------------------------------------------

  /** Newest first, across the registry's own log and every source that keeps its own. */
  historyItems(limit: number): HistoryRecord[] {
    const all = [...this.history.list(limit)];
    for (const p of this.providers) if (p.ownsHistory && p.settledHistory) all.push(...p.settledHistory(limit));
    return all.sort((a, b) => b.answeredAt - a.answeredAt).slice(0, limit);
  }
}
