// Target integrity guard for owner answers (/api/decide, /api/clarify, /api/comment).
//
// A client may send the target it captured when the owner opened the sheet / started the gesture:
// `expectedCardId`, `expectedBot`, `expectedItemNumber`, `expectedAskId`, `expectedAskEventId`.
// Every field is optional, so older clients and CLI callers that omit them keep working unchanged.
// When present they must agree with the payload's own target AND with the record the server resolves
// for that card id; otherwise the answer is refused with HTTP 409 before anything reaches Orca or the
// inbox:
//   - `target_mismatch`: the payload names a different card / bot / item than the one expected.
//   - `stale_target`:    the expected card left the queue, or its ask was replaced by a newer one.

import { DispatchError } from "./card-core";
import type { Card, TargetExpectation } from "../shared/types";

export interface ExpectedTarget {
  cardId?: string;
  bot?: string;
  itemNumber?: number;
  askId?: string;
  askEventId?: string;
}

const MAX_FIELD = 300;

function optString(v: unknown, field: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || v.length === 0 || v.length > MAX_FIELD) {
    throw new DispatchError("bad_expected", `${field} must be a non-empty string`, 400);
  }
  return v;
}

/** Reads and type-checks the optional expected-target fields; null when the caller sent none. */
export function readExpectedTarget(p: TargetExpectation | Record<string, unknown>): ExpectedTarget | null {
  const r = p as Record<string, unknown>;
  const out: ExpectedTarget = {};
  const cardId = optString(r.expectedCardId, "expectedCardId");
  const bot = optString(r.expectedBot, "expectedBot");
  const askId = optString(r.expectedAskId, "expectedAskId");
  const askEventId = optString(r.expectedAskEventId, "expectedAskEventId");
  if (cardId !== undefined) out.cardId = cardId;
  if (bot !== undefined) out.bot = bot;
  if (askId !== undefined) out.askId = askId;
  if (askEventId !== undefined) out.askEventId = askEventId;
  if (r.expectedItemNumber !== undefined && r.expectedItemNumber !== null) {
    const n = r.expectedItemNumber;
    if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) {
      throw new DispatchError("bad_expected", "expectedItemNumber must be a positive integer", 400);
    }
    out.itemNumber = n;
  }
  return Object.keys(out).length ? out : null;
}

/** The ask id a card answers: the inbox ask id (`inbox:<id>`), else the Orca ask event id. */
export function askIdOfCard(card: Pick<Card, "id" | "eventId">): string | undefined {
  if (card.id.startsWith("inbox:")) return card.id.slice("inbox:".length);
  return card.eventId;
}

const mismatch = (what: string) => new DispatchError("target_mismatch", `answer target does not match the card you opened (${what}); nothing was sent`, 409);
const stale = (what: string) => new DispatchError("stale_target", `the card you opened is no longer waiting for you (${what}); nothing was sent`, 409);

/**
 * Throws 409 `target_mismatch` / `stale_target` when the expected target disagrees with the payload
 * or with the resolved record. `resolved` is undefined when the source cannot look cards up (then only
 * the payload's own consistency is checked), and null when it looked and the card is gone.
 */
export function verifyTarget(
  payload: { cardId: unknown; botName: unknown; itemNumber: unknown },
  expected: ExpectedTarget | null,
  resolved: Card | null | undefined,
): void {
  if (!expected) return;
  if (expected.cardId !== undefined && expected.cardId !== payload.cardId) throw mismatch("card id");
  if (expected.bot !== undefined && expected.bot !== payload.botName) throw mismatch("bot");
  if (expected.itemNumber !== undefined && expected.itemNumber !== payload.itemNumber) throw mismatch("item number");
  if (resolved === undefined) return;
  if (resolved === null) throw stale("card left the queue");
  if (expected.cardId !== undefined && resolved.id !== expected.cardId) throw mismatch("card id");
  if (expected.bot !== undefined && resolved.botName !== expected.bot) throw mismatch("bot");
  if (expected.itemNumber !== undefined && resolved.itemNumber !== expected.itemNumber) throw mismatch("item number");
  if (expected.askId !== undefined && askIdOfCard(resolved) !== expected.askId) throw stale("the question was replaced");
  if (expected.askEventId !== undefined && resolved.eventId !== expected.askEventId) throw stale("the question was replaced");
}
