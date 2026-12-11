// Confirms an answer whose POST ended ambiguously (connection dropped, proxy 5xx): the server may have
// delivered it although the response never arrived. Instead of restoring the card as "failed", the
// client asks GET /api/outcome?requestId=… with backoff (1 s, 2 s, 4 s, 8 s, … within VERIFY_BUDGET_MS)
// and settles on what the server says. `poke()` checks immediately (page visible again, back online).
//
// - sent -> confirmed (the card stays answered).
// - inflight -> keep checking.
// - rejected -> the recorded 409 (the caller hands any draft back).
// - unknown_after_send -> possibly delivered; never re-sent.
// - failed -> a definitive failure before sending (the caller restores the card).
// - unknown -> the server never received the POST: re-sent ONCE with the same requestId (idempotent).
// When the budget runs out: last answer "unknown" -> give_up_unknown (nothing was delivered, restore);
// no answer at all (still offline) -> give_up_unreachable (do not claim a failure that may be false).

import type { DispatchResult, OutcomeResponse } from "../shared/types";
import { AmbiguousSendError, ApiError, type DispatchResponse } from "./api";
import type { Timers } from "./undo";

export const VERIFY_DELAYS_MS: readonly number[] = [1000, 2000, 4000, 8000];
export const VERIFY_BUDGET_MS = 30_000;
/** Automatic re-sends after the server confirmed it never saw the request. */
export const MAX_AUTO_RETRIES = 1;

export type VerifyEnd =
  | { kind: "sent"; result?: DispatchResult | DispatchResponse }
  | { kind: "rejected"; error: ApiError }
  | { kind: "unknown_after_send" }
  | { kind: "failed"; message: string }
  | { kind: "give_up_unknown" }
  | { kind: "give_up_unreachable" };

export interface VerifyDeps {
  requestId: string;
  check: (requestId: string) => Promise<OutcomeResponse>;
  /** Re-sends the exact same payload (same requestId). */
  resend: () => Promise<DispatchResponse>;
  timers: Timers;
  onEnd: (end: VerifyEnd) => void;
  delaysMs?: readonly number[];
  budgetMs?: number;
}

export class OutcomeVerifier {
  private startedAt = 0;
  private attempt = 0;
  private handle: unknown = undefined;
  private busy = false;
  private finished = false;
  private retries = 0;
  /** State of the last /api/outcome answer; null while the server was never reached (or after an ambiguous re-send). */
  private lastAnswer: OutcomeResponse["state"] | null = null;
  readonly delays: readonly number[];
  readonly budgetMs: number;

  constructor(private deps: VerifyDeps) {
    this.delays = deps.delaysMs ?? VERIFY_DELAYS_MS;
    this.budgetMs = deps.budgetMs ?? VERIFY_BUDGET_MS;
  }

  get done(): boolean {
    return this.finished;
  }

  get retryCount(): number {
    return this.retries;
  }

  start(): void {
    this.startedAt = this.deps.timers.now();
    this.scheduleNext();
  }

  /** Checks right away (visibilitychange -> visible, window "online"). */
  poke(): void {
    if (this.finished || this.busy) return;
    this.clearTimer();
    void this.run();
  }

  private clearTimer(): void {
    if (this.handle !== undefined) this.deps.timers.clear(this.handle);
    this.handle = undefined;
  }

  private scheduleNext(): void {
    if (this.finished) return;
    const remaining = this.startedAt + this.budgetMs - this.deps.timers.now();
    if (remaining <= 0) {
      this.end(this.lastAnswer === "unknown" ? { kind: "give_up_unknown" } : { kind: "give_up_unreachable" });
      return;
    }
    const base = this.delays[Math.min(this.attempt, this.delays.length - 1)] ?? 1000;
    this.attempt++;
    this.handle = this.deps.timers.set(() => {
      this.handle = undefined;
      void this.run();
    }, Math.max(1, Math.min(base, remaining)));
  }

  private end(e: VerifyEnd): void {
    if (this.finished) return;
    this.finished = true;
    this.clearTimer();
    this.deps.onEnd(e);
  }

  private async run(): Promise<void> {
    if (this.finished || this.busy) return;
    this.busy = true;
    try {
      await this.checkOnce();
    } finally {
      this.busy = false;
    }
    if (!this.finished) this.scheduleNext();
  }

  private async checkOnce(): Promise<void> {
    let out: OutcomeResponse;
    try {
      out = await this.deps.check(this.deps.requestId);
    } catch {
      return; // still unreachable: keep the last answer and try again later
    }
    this.lastAnswer = out.state;
    switch (out.state) {
      case "sent":
        this.end({ kind: "sent", ...(out.result ? { result: out.result } : {}) });
        return;
      case "inflight":
        return;
      case "rejected":
        this.end({ kind: "rejected", error: new ApiError(out.message ?? "refused", out.status ?? 409, out.code) });
        return;
      case "unknown_after_send":
        this.end({ kind: "unknown_after_send" });
        return;
      case "failed":
        this.end({ kind: "failed", message: out.message ?? out.code ?? "failed" });
        return;
      case "unknown":
        if (this.retries < MAX_AUTO_RETRIES) await this.resendOnce();
        return;
    }
  }

  private async resendOnce(): Promise<void> {
    this.retries++;
    try {
      const res = await this.deps.resend();
      this.end({ kind: "sent", result: res });
    } catch (e) {
      if (e instanceof AmbiguousSendError) {
        if (e.kind === "send_unknown") this.end({ kind: "unknown_after_send" });
        else this.lastAnswer = null; // the re-send may have landed: only the server can tell now
        return;
      }
      if (e instanceof ApiError && e.status === 409) {
        this.end({ kind: "rejected", error: e });
        return;
      }
      this.end({ kind: "failed", message: (e as Error)?.message ?? "failed" });
    }
  }
}
