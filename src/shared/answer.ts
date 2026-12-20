// Pure answer rules shared by the server (validation, message) and the client (UI gating).
// No DOM and no Node APIs, so both bundles can import it.

import { CHAT_ATTACH_ID_RE, CHAT_ATTACH_MAX_COUNT } from "./agent-chat";
import type { AnswerPick, Card, ChoiceOption, MultiBy } from "./types";
import { allChoices, ANSWER_COMMENT_MAX, DIRECTIONS, MULTI_PICK_MAX } from "./types";

/** Human-readable fallback text when the owner sends attachments with empty text & chips. */
export function attachmentOnlyCommentText(count: number): string {
  return `添付ファイル ${count} 件を送信しました`;
}

/** A card never has more questions than this (ask.ts keeps the first 8). */
export const MAX_ANSWERS = 8;

/** How long the 押さえて確定 / 長押しで確定 button must be held, in ms. */
export const HOLD_MS = 650;

/** An irreversible choice (戻せない with a reason): it is only sent after a hold. */
export function needsHold(c: ChoiceOption | null | undefined): boolean {
  return !!c && (c.irreversible === true || (c.plain?.reversible === "no" && !!c.plain.why));
}

/** A handoff does not run the automatic operation. An independently declared risk still needs a hold. */
export function needsAnswerHold(c: ChoiceOption | null | undefined, handoff: boolean): boolean {
  return needsHold(c) && (!handoff || !c?.irreversible || !!c.plain?.why);
}

/** True for a per-question free-comment answer (「コメントで答える」). */
export function isCommentPick(pick: AnswerPick | null | undefined): pick is AnswerPick & { comment: string } {
  return !!pick && typeof pick.comment === "string";
}

/** True for a multi-select answer (several options of one question, `options`). */
export function isMultiPick(pick: AnswerPick | null | undefined): pick is AnswerPick & { options: number[] } {
  return !!pick && Array.isArray(pick.options);
}

/**
 * The agent's own reply options of question `q` (fixed go / reject / god choices excluded), in agent
 * order (replyIndex ascending). Question 0 reads `card.choices` like every other edge lookup.
 */
export function replyOptionsOf(card: Card, q: number): ChoiceOption[] {
  const question = card.questions[q];
  if (!question && q !== 0) return [];
  const edges = q === 0 ? card.choices : question!.choices;
  return allChoices(edges, question?.more ?? [])
    .filter((c) => c.kind === "reply" && typeof c.replyIndex === "number")
    .sort((a, b) => a.replyIndex! - b.replyIndex!);
}

/**
 * One ChoiceOption standing for a checked set (agent order): label "A, B" (Orca's own wording), never
 * recommended, irreversible (needs the hold) when any member is.
 */
export function multiChoice(set: readonly ChoiceOption[]): ChoiceOption {
  const hard = set.filter(needsHold);
  const out: ChoiceOption = { kind: "reply", label: set.map((c) => c.label).join(", "), replyIndex: null };
  if (hard.length) out.plain = { reversible: "no", why: hard.map((c) => c.plain?.why ? `${c.label}: ${c.plain.why}` : c.label).join(" / ") };
  return out;
}

/** The options a multi pick names, in agent order; null when any index is not a reply option of `q`. */
export function multiSetOf(card: Card, pick: AnswerPick & { options: number[] }): ChoiceOption[] | null {
  const replies = replyOptionsOf(card, pick.q);
  const set: ChoiceOption[] = [];
  for (const i of pick.options) {
    const c = replies.find((r) => r.replyIndex === i);
    if (!c || set.includes(c)) return null;
    set.push(c);
  }
  return set.sort((a, b) => a.replyIndex! - b.replyIndex!);
}

/** A free-comment answer seen as a choice: a reply whose label is the owner's words (never held). */
export function commentChoice(text: string, attachmentCount = 0): ChoiceOption {
  const trimmed = text.trim();
  return { kind: "reply", label: trimmed || attachmentOnlyCommentText(attachmentCount), replyIndex: null };
}

/**
 * The choice a pick points at. Question 0 uses `card.choices` (fixed choices included). A comment pick
 * on a real question of a multi-question card resolves to `commentChoice(text, attachmentCount)`.
 */
export function choiceForPick(card: Card, pick: AnswerPick): ChoiceOption | null {
  if (isCommentPick(pick)) {
    const attCount = Array.isArray(pick.attachmentIds) ? pick.attachmentIds.length : 0;
    if (card.questions.length < 2 || !card.questions[pick.q] || (!pick.comment.trim() && attCount === 0)) return null;
    return commentChoice(pick.comment, attCount);
  }
  if (isMultiPick(pick)) {
    if (pick.options.length === 0 || replyOptionsOf(card, pick.q).length < 2) return null;
    const set = multiSetOf(card, pick);
    return set ? multiChoice(set) : null;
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

/** One resolved answer. `comment` is set (and `choice` is `commentChoice(comment, attachmentIds.length)`) for free-comment answers. */
export interface ResolvedAnswer {
  q: number;
  choice: ChoiceOption;
  comment?: string;
  /** Validated 32-hex attachment IDs attached to a per-question comment answer. */
  attachmentIds?: string[];
  /** Multi-select: every chosen option, agent order (`choice` is then multiChoice(multi)). */
  multi?: ChoiceOption[];
  /** Who made it multi: the asker (`multi: true`), the prompt wording, or the owner's own toggle. */
  multiBy?: MultiBy;
}

export type PickCheck =
  | { ok: true; answers: ResolvedAnswer[] }
  | { ok: false; code: string; message: string };

/** Shape only (no card needed): an array of 1..8 `{ q, dir | more | comment | options }`. */
export function checkPickShape(raw: unknown): PickCheck | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_ANSWERS) {
    return { ok: false, code: "bad_answers", message: `answers must be an array of 1..${MAX_ANSWERS}` };
  }
  for (const p of raw as unknown[]) {
    if (!p || typeof p !== "object") return { ok: false, code: "bad_answers", message: "answer must be an object" };
    const { q, dir, more, comment, options, attachmentIds } = p as Record<string, unknown>;
    if (typeof q !== "number" || !Number.isInteger(q) || q < 0 || q >= MAX_ANSWERS) return { ok: false, code: "bad_answers", message: "answer.q is out of range" };
    const hasDir = dir !== undefined;
    const hasMore = more !== undefined;
    const hasComment = comment !== undefined;
    const hasOptions = options !== undefined;
    if (Number(hasDir) + Number(hasMore) + Number(hasComment) + Number(hasOptions) !== 1) {
      return { ok: false, code: "bad_answers", message: hasOptions ? "answer needs exactly one of dir / more / comment / options" : "answer needs exactly one of dir / more / comment" };
    }
    if (attachmentIds !== undefined) {
      if (!hasComment) return { ok: false, code: "bad_attachments", message: "answer.attachmentIds is only allowed on comment answers" };
      if (!Array.isArray(attachmentIds)) return { ok: false, code: "bad_attachments", message: "answer.attachmentIds must be an array" };
      if (attachmentIds.length > CHAT_ATTACH_MAX_COUNT) {
        return { ok: false, code: "too_many_attachments", message: `at most ${CHAT_ATTACH_MAX_COUNT} attachments per answer` };
      }
      const seenAtt = new Set<string>();
      for (const id of attachmentIds) {
        if (typeof id !== "string" || !CHAT_ATTACH_ID_RE.test(id) || seenAtt.has(id)) {
          return { ok: false, code: "bad_attachments", message: "invalid attachment id" };
        }
        seenAtt.add(id);
      }
    }
    if (hasOptions) {
      if (!Array.isArray(options)) return { ok: false, code: "bad_options", message: "answer.options must be an array of option indices" };
      if (options.length === 0) return { ok: false, code: "empty_options", message: "answer.options is empty (pick at least one)" };
      if (options.length > MULTI_PICK_MAX) return { ok: false, code: "bad_options", message: `answer.options has at most ${MULTI_PICK_MAX} entries` };
      if (!options.every((i) => typeof i === "number" && Number.isInteger(i) && i >= 0)) return { ok: false, code: "bad_options", message: "answer.options must be non-negative integers" };
      if (new Set(options).size !== options.length) return { ok: false, code: "bad_options", message: "answer.options has duplicates" };
    }
    if (hasComment) {
      if (typeof comment !== "string") return { ok: false, code: "bad_comment", message: "answer.comment must be a string" };
      const attCount = Array.isArray(attachmentIds) ? attachmentIds.length : 0;
      if (!comment.trim() && attCount === 0) return { ok: false, code: "empty_comment", message: "answer.comment is empty" };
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
      const attIds = Array.isArray(p.attachmentIds) && p.attachmentIds.length ? [...p.attachmentIds] : undefined;
      answers.push({
        q: p.q,
        choice: commentChoice(text, attIds?.length ?? 0),
        comment: text,
        ...(attIds ? { attachmentIds: attIds } : {}),
      });
      continue;
    }
    if (isMultiPick(p)) {
      if (replyOptionsOf(card, p.q).length < 2) return { ok: false, code: "not_multi", message: `question ${p.q} has no reply options to pick several of` };
      const set = multiSetOf(card, p);
      if (!set) return { ok: false, code: "bad_options", message: `question ${p.q} has no such option` };
      answers.push({ q: p.q, choice: multiChoice(set), multi: set, multiBy: card.questions[p.q]?.multi ?? "owner" });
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
    return p.dir ? `swipe-${p.dir}` : isCommentPick(p) ? "comment" : isMultiPick(p) ? "multi" : "tap";
  }
  return "sequence";
}
