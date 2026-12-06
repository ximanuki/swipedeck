// Pure answer rules shared by the server (validation, message) and the client (UI gating).
// No DOM and no Node APIs, so both bundles can import it.

import type { AnswerPick, Card, ChoiceOption } from "./types";
import { DIRECTIONS } from "./types";

/** A card never has more questions than this (ask.ts keeps the first 8). */
export const MAX_ANSWERS = 8;

/** How long the 押さえて確定 / 長押しで確定 button must be held, in ms. */
export const HOLD_MS = 650;

/** An irreversible choice (戻せない with a reason): it is only sent after a hold. */
export function needsHold(c: ChoiceOption | null | undefined): boolean {
  return !!c && c.plain?.reversible === "no" && !!c.plain.why;
}

/** The choice a pick points at. Question 0 uses `card.choices` (fixed choices included). */
export function choiceForPick(card: Card, pick: AnswerPick): ChoiceOption | null {
  const q = card.questions[pick.q];
  if (!q && pick.q !== 0) return null;
  if (pick.dir !== undefined) {
    const map = pick.q === 0 ? card.choices : q!.choices;
    return map[pick.dir] ?? null;
  }
  if (pick.more !== undefined) return q?.more[pick.more] ?? null;
  return null;
}

export type PickCheck =
  | { ok: true; answers: Array<{ q: number; choice: ChoiceOption }> }
  | { ok: false; code: string; message: string };

/** Shape only (no card needed): an array of 1..8 `{ q, dir | more }`. */
export function checkPickShape(raw: unknown): PickCheck | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_ANSWERS) {
    return { ok: false, code: "bad_answers", message: `answers must be an array of 1..${MAX_ANSWERS}` };
  }
  for (const p of raw as unknown[]) {
    if (!p || typeof p !== "object") return { ok: false, code: "bad_answers", message: "answer must be an object" };
    const { q, dir, more } = p as Record<string, unknown>;
    if (typeof q !== "number" || !Number.isInteger(q) || q < 0 || q >= MAX_ANSWERS) return { ok: false, code: "bad_answers", message: "answer.q is out of range" };
    const hasDir = dir !== undefined;
    const hasMore = more !== undefined;
    if (hasDir === hasMore) return { ok: false, code: "bad_answers", message: "answer needs exactly one of dir / more" };
    if (hasDir && !DIRECTIONS.includes(dir as never)) return { ok: false, code: "bad_direction", message: "invalid direction" };
    if (hasMore && (typeof more !== "number" || !Number.isInteger(more) || more < 0)) return { ok: false, code: "bad_answers", message: "answer.more must be a non-negative integer" };
  }
  return null;
}

/**
 * Resolves picks against the card: every pick must point at a real choice (an empty edge is a wall), each
 * question at most once, and a sequence card (2+ questions) must answer every question.
 */
export function resolvePicks(card: Card, raw: unknown): PickCheck {
  const shape = checkPickShape(raw);
  if (shape) return shape;
  const picks = raw as AnswerPick[];
  const seen = new Set<number>();
  const answers: Array<{ q: number; choice: ChoiceOption }> = [];
  for (const p of picks) {
    if (seen.has(p.q)) return { ok: false, code: "bad_answers", message: `question ${p.q} answered twice` };
    seen.add(p.q);
    const choice = choiceForPick(card, p);
    if (!choice) return { ok: false, code: p.dir ? "wall" : "bad_answers", message: `no choice for question ${p.q}` };
    answers.push({ q: p.q, choice });
  }
  if (card.questions.length >= 2 && answers.length !== card.questions.length) {
    return { ok: false, code: "incomplete", message: `answer all ${card.questions.length} questions in one message` };
  }
  answers.sort((a, b) => a.q - b.q);
  return { ok: true, answers };
}

/** `via` of the machine line: swipe-<dir> for one swipe, tap for one tap row, sequence otherwise. */
export function viaFor(picks: AnswerPick[]): string {
  if (picks.length === 1) {
    const p = picks[0]!;
    return p.dir ? `swipe-${p.dir}` : "tap";
  }
  return "sequence";
}
