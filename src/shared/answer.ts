// Pure answer rules shared by the server (validation, message) and the client (UI gating).
// No DOM and no Node APIs, so both bundles can import it.

import type { AnswerPick, Card, ChoiceOption } from "./types";
import { ANSWER_COMMENT_MAX, DIRECTIONS } from "./types";

/** A card never has more questions than this (ask.ts keeps the first 8). */
export const MAX_ANSWERS = 8;

/** How long the 押さえて確定 / 長押しで確定 button must be held, in ms. */
export const HOLD_MS = 650;

/** An irreversible choice (戻せない with a reason): it is only sent after a hold. */
export function needsHold(c: ChoiceOption | null | undefined): boolean {
  return !!c && c.plain?.reversible === "no" && !!c.plain.why;
}

/** True for a per-question free-comment answer (「コメントで答える」). */
export function isCommentPick(pick: AnswerPick | null | undefined): pick is AnswerPick & { comment: string } {
  return !!pick && typeof pick.comment === "string";
}

/** A free-comment answer seen as a choice: a reply whose label is the owner's words (never held). */
export function commentChoice(text: string): ChoiceOption {
  return { kind: "reply", label: text.trim(), replyIndex: null };
}

/**
 * The choice a pick points at. Question 0 uses `card.choices` (fixed choices included). A comment pick
 * on a real question of a multi-question card resolves to `commentChoice(text)`.
 */
export function choiceForPick(card: Card, pick: AnswerPick): ChoiceOption | null {
  if (isCommentPick(pick)) {
    if (card.questions.length < 2 || !card.questions[pick.q] || !pick.comment.trim()) return null;
    return commentChoice(pick.comment);
  }
  const q = card.questions[pick.q];
  if (!q && pick.q !== 0) return null;
  if (pick.dir !== undefined) {
    const map = pick.q === 0 ? card.choices : q!.choices;
    return map[pick.dir] ?? null;
  }
  if (pick.more !== undefined) return q?.more[pick.more] ?? null;
  return null;
}

/** One resolved answer. `comment` is set (and `choice` is `commentChoice(comment)`) for free-comment answers. */
export interface ResolvedAnswer {
  q: number;
  choice: ChoiceOption;
  comment?: string;
}

export type PickCheck =
  | { ok: true; answers: ResolvedAnswer[] }
  | { ok: false; code: string; message: string };

/** Shape only (no card needed): an array of 1..8 `{ q, dir | more | comment }`. */
export function checkPickShape(raw: unknown): PickCheck | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_ANSWERS) {
    return { ok: false, code: "bad_answers", message: `answers must be an array of 1..${MAX_ANSWERS}` };
  }
  for (const p of raw as unknown[]) {
    if (!p || typeof p !== "object") return { ok: false, code: "bad_answers", message: "answer must be an object" };
    const { q, dir, more, comment } = p as Record<string, unknown>;
    if (typeof q !== "number" || !Number.isInteger(q) || q < 0 || q >= MAX_ANSWERS) return { ok: false, code: "bad_answers", message: "answer.q is out of range" };
    const hasDir = dir !== undefined;
    const hasMore = more !== undefined;
    const hasComment = comment !== undefined;
    if (Number(hasDir) + Number(hasMore) + Number(hasComment) !== 1) return { ok: false, code: "bad_answers", message: "answer needs exactly one of dir / more / comment" };
    if (hasComment) {
      if (typeof comment !== "string") return { ok: false, code: "bad_comment", message: "answer.comment must be a string" };
      if (!comment.trim()) return { ok: false, code: "empty_comment", message: "answer.comment is empty" };
      if (comment.length > ANSWER_COMMENT_MAX) return { ok: false, code: "too_long", message: `answer.comment exceeds ${ANSWER_COMMENT_MAX} chars` };
    }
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
  const answers: ResolvedAnswer[] = [];
  for (const p of picks) {
    if (seen.has(p.q)) return { ok: false, code: "bad_answers", message: `question ${p.q} answered twice` };
    seen.add(p.q);
    if (isCommentPick(p)) {
      // Free-comment answers exist only on multi-question cards, and only for a real question.
      if (card.questions.length < 2) return { ok: false, code: "bad_answers", message: "comment answers need a multi-question card (use /api/comment)" };
      if (!card.questions[p.q]) return { ok: false, code: "bad_answers", message: `no question ${p.q} for a comment answer` };
      const text = p.comment.trim();
      answers.push({ q: p.q, choice: commentChoice(text), comment: text });
      continue;
    }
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
    return p.dir ? `swipe-${p.dir}` : isCommentPick(p) ? "comment" : "tap";
  }
  return "sequence";
}
