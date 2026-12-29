import { orcaSubjectBrand } from "./brand-env";
// Pure card / message helpers shared by every provider (Orca adapter, generic HTTP inbox).
// No I/O: the Orca CLI bridge and the inbox both build cards and owner-answer messages here.

import { planAction } from "./actions";
import { wikiHint } from "./wiki";
import { askToCardParts, type RawAsk } from "./ask";
import { attachmentOnlyCommentText, checkPickShape, needsAnswerHold, resolvePicks, viaFor, type ResolvedAnswer } from "../shared/answer";
import { attachmentView, formatAttachmentBytes, type ChatAttachment } from "../shared/agent-chat";
import { chatFirst, clarifyLead, clarifyReasons, clarifySteps, cleanWord, legacyReason, reasonTitles, sameWord, shortTitle, type ClarifyDetail } from "../shared/clarify";
import type { AnswerPick, Card, ChoiceMap, ChoiceOption, ClarifyLang, ClarifyPayload, ClarifyReason, ClarifyReasonId, ClarifyVisualStyle, CommentPayload, DecisionPayload, Direction, MediaAsset, MultiBy, QuestionContext, ResolutionHandling } from "../shared/types";
import { CLARIFY_ACCEPTED_IDS, CLARIFY_KNOWN_IDS, CLARIFY_REASON_IDS } from "../shared/clarify-reasons";
import { QUICK_REPLY_PROMPT_MAX, QUICK_REPLY_SELECT_MAX } from "../shared/quick-replies";
import { CLARIFY_REASONS, CLARIFY_VISUAL_STYLES, DIRECTIONS, NOTE_MAX, UNKNOWN_TERMS_MAX } from "../shared/types";
import type { ResolvedChatAttachment } from "./chat-attachments";

export { attachmentOnlyCommentText };

/** Path-free attachment list for Orca handoff bodies (files are delivered via `--file` argv). */
function pathFreeAttBlock(resolved: readonly ResolvedChatAttachment[]): string {
  if (!resolved.length) return "";
  const lines = resolved.map((a) => `- ${a.name} (${a.mime}, ${formatAttachmentBytes(a.size)})`);
  return `[添付ファイル]\n${lines.join("\n")}`;
}

// ---------------------------------------------------------------------------
// Card mapping
// ---------------------------------------------------------------------------

/** Cards with media but no options: review the deliverable. Down is a wall (no 4th choice). */
export const FIXED_CHOICES: ChoiceMap = {
  right: { kind: "go", label: "承認", detail: "このまま進めてください。", replyIndex: null },
  left: { kind: "reject", label: "ボツ", detail: "この案は採用しません。作り直しを依頼します。", replyIndex: null },
  up: { kind: "god", label: "神", detail: "最高評価で採用。これを基準にしてください。", replyIndex: null },
  down: null,
};

/** Cards with neither options nor media: the owner mostly answers by voice. */
export const OPEN_CHOICES: ChoiceMap = {
  right: { kind: "go", label: "調べて進めて", detail: "Bot が自分で確かめて、推奨の既定で進めてください。", replyIndex: null },
  left: { kind: "reject", label: "止めて", detail: "この作業はいったん止めてください。", replyIndex: null },
  up: null,
  down: null,
};

export function cloneMap(m: ChoiceMap): ChoiceMap {
  return {
    right: m.right ? { ...m.right } : null,
    left: m.left ? { ...m.left } : null,
    up: m.up ? { ...m.up } : null,
    down: m.down ? { ...m.down } : null,
  };
}

export function guessAspect(name: string, mime?: string): number {
  // Real dimensions are unknown until the browser loads the media; the client corrects
  // the aspect on load. PDFs default to A4 portrait unless the filename hints at landscape/slides.
  if (mime === "application/pdf" || /\.pdf$/i.test(name)) {
    if (/slide|landscape|16x9|16-9|横/i.test(name)) return 16 / 9;
    return 210 / 297;
  }
  // Video and images default to 16:9 (most bot deliverables).
  if (/portrait|9x16|9-16|vertical|縦/i.test(name)) return 9 / 16;
  return 16 / 9;
}

export function mediaKind(mime: string): MediaAsset["kind"] {
  if (mime === "application/pdf") return "pdf";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "image/svg+xml") return "svg";
  if (mime.startsWith("image/")) return "image";
  return "file";
}

/**
 * Fills the choice / question / layer fields of a card from its ask (same rule for every provider):
 * an ask with questions drives the layers, kind and risk; replies become the 4 edges (5th+ tap rows);
 * a question without replies, or no ask at all, gets the review (media) or open choices.
 */
export function applyAskToCard(card: Card, ask: RawAsk | null, hasMedia: boolean, resolvedOriginal: string, clean: (s: string | null | undefined) => string = (s) => String(s ?? "").trim()): void {
  if (ask && (ask.questions ?? []).length > 0) {
    const effectiveAsk: RawAsk = { ...ask, context: clean(ask.context) || resolvedOriginal };
    const parts = askToCardParts(effectiveAsk, hasMedia);
    card.questions = parts.questions;
    card.layers = { ...parts.layers, original: resolvedOriginal };
    card.kind = parts.kind;
    card.risk = parts.risk;
    const first = parts.questions[0]!;
    const fallback = hasMedia ? FIXED_CHOICES : OPEN_CHOICES;
    if (parts.questions.length >= 2) {
      for (const q of parts.questions) {
        if (!q.choices.right && q.more.length === 0) q.choices = cloneMap(fallback);
      }
    }
    const hasReplies = !!first.choices.right;
    card.mode = hasReplies ? "dynamic" : "fixed";
    card.choices = hasReplies ? first.choices : cloneMap(fallback);
    card.question = first.prompt;
  } else {
    card.choices = cloneMap(hasMedia ? FIXED_CHOICES : OPEN_CHOICES);
    card.question = card.layers.decide;
  }
}

export class DispatchError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** Max length of a comment body; Orca messages are meant to be read on a phone. */
export const COMMENT_MAX = 4000;
/** Quick replies per comment and chars per one: all that can be selected, each in full. */
export const COMMENT_CHIPS_MAX = QUICK_REPLY_SELECT_MAX;
export const COMMENT_CHIP_LEN = QUICK_REPLY_PROMPT_MAX;

/** Max length of a client-sent question prompt (it is only checked; the card's own prompt is what is sent). */
export const QUESTION_CONTEXT_PROMPT_MAX = 2000;

/** Shape of an optional `questionContext` (no card needed). Throws 400 `bad_question_context`; null when omitted. */
export function checkQuestionContextShape(raw: unknown): { index: number; total?: number } | null {
  if (raw === undefined || raw === null) return null;
  const bad = (why: string) => new DispatchError("bad_question_context", `questionContext ${why}`, 400);
  if (typeof raw !== "object" || Array.isArray(raw)) throw bad("must be an object { index, total, prompt? }");
  const r = raw as Record<string, unknown>;
  if (typeof r.index !== "number" || !Number.isInteger(r.index) || r.index < 0) throw bad("index must be a non-negative integer");
  let total: number | undefined;
  if (r.total !== undefined) {
    if (typeof r.total !== "number" || !Number.isInteger(r.total) || r.total < 1) throw bad("total must be a positive integer");
    if (r.index >= r.total) throw bad("index must be below total");
    total = r.total;
  }
  if (r.prompt !== undefined && (typeof r.prompt !== "string" || r.prompt.length > QUESTION_CONTEXT_PROMPT_MAX)) throw bad(`prompt must be a string of at most ${QUESTION_CONTEXT_PROMPT_MAX} chars`);
  return total === undefined ? { index: r.index } : { index: r.index, total };
}

/**
 * The authoritative question context for a comment on `card`: index from the client, total and prompt
 * from the card itself (a client cannot forge another question's text). Single-question cards drop it
 * (null, legacy wording); an index outside the card's questions is a 400.
 */
export function resolveQuestionContext(card: Pick<Card, "questions">, shape: { index: number; total?: number } | null): QuestionContext | null {
  if (!shape) return null;
  const total = card.questions.length;
  if (total <= 1) return null;
  if (shape.index >= total) throw new DispatchError("bad_question_context", `questionContext.index must be below ${total}`, 400);
  return { index: shape.index, total, prompt: card.questions[shape.index]?.prompt ?? "" };
}

/** Validated comment: text within COMMENT_MAX, string chips only (bounded), never all empty (text / chips / attachments). */
export function checkComment(
  p: CommentPayload,
  opts: { attachmentCount?: number } = {},
): { text: string; chips: string[]; questionContext: { index: number; total?: number } | null } {
  const text = typeof p.text === "string" ? p.text : "";
  const chips = Array.isArray(p.chips) ? p.chips.filter((c): c is string => typeof c === "string").map((c) => c.slice(0, COMMENT_CHIP_LEN)).slice(0, COMMENT_CHIPS_MAX) : [];
  const attachmentCount = opts.attachmentCount ?? 0;
  if (!text.trim() && chips.length === 0 && attachmentCount === 0) throw new DispatchError("empty", "comment is empty");
  if (text.length > COMMENT_MAX) throw new DispatchError("too_long", `comment exceeds ${COMMENT_MAX} chars`);
  const questionContext = checkQuestionContextShape((p as { questionContext?: unknown }).questionContext);
  return { text, chips, questionContext };
}

/** One line for a question prompt inside 「…」 (whitespace collapsed, control chars removed, capped). */
export function promptOneLine(prompt: string, max = 160): string {
  return clip(String(prompt ?? "").replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim(), max);
}

/** `対象: 2/3 問目「<prompt>」` — the header an immediate comment on a multi-question card carries. */
export function questionContextHeader(ctx: QuestionContext): string {
  const prompt = promptOneLine(ctx.prompt ?? "");
  return `対象: ${ctx.index + 1}/${ctx.total} 問目${prompt ? `「${prompt}」` : ""}`;
}

/**
 * Who reads a message. "orca" (default): an Orca bot, so the message carries the
 * 【受信 Bot への最優先手順】 Orca CLI directive. "agent": any other AI agent (HTTP inbox / MCP),
 * which never runs Orca CLI commands, so the directive is left out.
 */
export interface MessageAudience {
  audience?: "orca" | "agent";
}


// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

const DIR_JA: Record<Direction, string> = { right: "右", left: "左", up: "上", down: "下" };

/** Subject is capped at 80 chars so Orca's list view stays one line (documented limit). */
export const SUBJECT_MAX = 80;

function clip(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1) + "…";
}

const KIND_ANSWER: Record<Exclude<ChoiceOption["kind"], "reply">, string> = {
  go: "承認。このまま進めてください。",
  reject: "ボツ。この案は採用せず、作り直してください。",
  god: "神。最高評価で採用し、これを基準にしてください。",
};

/** The machine-readable last line every SwipeDuck message ends with. */
export interface SwipeDeckLine {
  v: 1;
  item: number;
  ask: string | null;
  /**
   * `via: "comment"` marks a per-question free-comment answer (`option` is then null). A multi-select
   * answer has `option: null`, `label` = the labels joined with ", " (Orca's own wording) and the
   * additive `multi` / `options` (agent order) / `labels` / `multiBy`.
   */
  answers: Array<{
    q: number;
    option: number | null;
    label: string;
    via?: "comment";
    attachments?: ChatAttachment[];
    multi?: true;
    options?: number[];
    labels?: string[];
    multiBy?: MultiBy;
  }>;
  via: string;
  note: string | null;
}

/** Max length of the summary quoted inside the Step-1 status command. */
export const DIRECTIVE_SUMMARY_MAX = 80;

/**
 * Step 1 for the receiving bot: move the item out of needs-you before anything else, so the
 * same ask is not shown to the owner again. The summary is put inside single quotes in a shell
 * command, so quotes and line breaks are removed and the length is capped.
 */
export type DirectiveKind = "answer" | "comment" | "clarify";

/** Removes what could break out of single quotes or a Markdown inline code span, and caps the length. */
function safeSummary(summary: string): string {
  return clip(
    String(summary ?? "")
      .replace(/['\u2018\u2019`\\]/g, "")
      .replace(/[\r\n\t\u0000-\u001F\u007F-\u009F]+/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
    DIRECTIVE_SUMMARY_MAX,
  );
}

/** `chatFirst`: the owner asked for a view in chat, so a 1-3 line report would be the wrong thing to send. */
export function clearDirective(itemNumber: number, summary: string, kind: DirectiveKind = "answer", chatFirst = false): string {
  const n = Number.isInteger(itemNumber) && itemNumber > 0 ? itemNumber : 0;
  const safe = safeSummary(summary);
  const label: Record<DirectiveKind, string> = {
    answer: "回答",
    comment: "補足",
    clarify: "未決定・言直",
  };
  const prefix: Record<DirectiveKind, string> = {
    answer: "SD回答",
    comment: "SD補足",
    clarify: "SD分からん",
  };
  return `手順(${label[kind]}): \`orca bot item show ${n}\`→\`orca bot item set ${n} --expected-version <V> --status in-progress --comment '${prefix[kind]}: ${safe}'\`。${chatFirst ? "チャットで考えを返す" : "チャット1〜3行報告"}(NO_REPLY不可)・SwipeDuck宛orca orchestration reply不要`;
}

/**
 * Steps for a question-gate bounce. Unlike an answer, the item must stay in needs-you: the bot replaces
 * the question in place, and if it never does, SwipeDuck can still find the question and show it.
 */
export function reaskDirective(itemNumber: number): string {
  const n = Number.isInteger(itemNumber) && itemNumber > 0 ? itemNumber : 0;
  return [
    "【受信 Bot への最優先手順】",
    `これは SwipeDuck の自動チェックからの #${n} の差し戻しです（オーナーの回答ではありません）。確認待ち（needs-you）は解除せず、上の直し方どおりに直した問いを同じ Item に出し直してください。新しい問いを出すと、前の問いは置き換わります。`,
    `1. \`orca bot item show ${n}\` で現在の Version を確認`,
    `2. \`orca bot item set ${n} --expected-version <Version> --status needs-you --comment '<状況>' --ask '<直した問い>' --option '<選択肢> | 変わること: <誰の何がどう変わるか> ／ よい点: … ／ 悪い点: … ／ 手間: …' --file <画像や動画のパス>\` で出し直す（付けるものが無ければ --file は省く）`,
    "出し直せないときは、何も変えなくて大丈夫です。30 分後に、元の問いが注記付きでオーナーに出ます。",
  ].join("\n");
}

/** Machine line of a question-gate bounce: no answers, only which rules held the ask back. */
export interface SwipeDeckGateLine {
  v: 1;
  item: number;
  ask: string | null;
  kind: "gate";
  rules: string[];
}

export function machineLine(line: SwipeDeckLine | SwipeDeckGateLine): string {
  return `swipedeck: ${JSON.stringify(line)}`;
}

/**
 * The answer, written the way Orca writes an owner's answer ("問い → 答え" per line),
 * then the optional ひとこと, then one machine line the bot can parse without guessing.
 */
export function formatDecisionMessage(card: Card, dir: Direction, note?: string): { subject: string; body: string } {
  const choice = card.choices[dir];
  if (!choice) throw new Error("no answer on that edge");
  return formatAnswerMessage(card, [{ q: 0, choice }], `swipe-${dir}`, note);
}

function howJa(via: string, count: number): string {
  if (via.startsWith("swipe-")) return `${DIR_JA[via.slice(6) as Direction] ?? ""}スワイプ`;
  if (via === "tap") return "行をタップ";
  if (via === "sequence") return `順番に ${count} 問`;
  if (via === "comment") return "コメントで回答";
  if (via === "multi") return `複数選択 ${count} 件`;
  return via;
}

/** Marker in front of a free-comment answer, so a bot sees at a glance it is not one of its options. */
export const COMMENT_ANSWER_TAG = "[コメント]";

/** Short label of an answer (subject, directive, history): the option label or `[コメント] <text>`. */
export function answerLabelOf(a: ResolvedAnswer): string {
  if (a.comment !== undefined) {
    const attCount = a.attachmentIds?.length ?? 0;
    const text = promptOneLine(a.comment, 120);
    if (!text && attCount > 0) return `${COMMENT_ANSWER_TAG} ${attachmentOnlyCommentText(attCount)}`;
    return attCount > 0 ? `${COMMENT_ANSWER_TAG} ${text} (添付${attCount}件)` : `${COMMENT_ANSWER_TAG} ${text}`;
  }
  return a.choice.label;
}

/** Subject-sized label: a multi-select answer reads `<first> 他N件`; everything else is answerLabelOf. */
export function answerShortLabelOf(a: ResolvedAnswer): string {
  if (a.multi && a.multi.length >= 2) return `${a.multi[0]!.label} 他${a.multi.length - 1}件`;
  return answerLabelOf(a);
}

/**
 * The line telling the bot that a multi-select answer came to a question it asked as single select
 * (only for 2+ picks; an asker who set `multi: true` needs no note).
 */
export function multiNoteLine(prompt: string, a: ResolvedAnswer, hintPhrase?: string): string | null {
  if (!a.multi || a.multi.length < 2 || !a.multiBy || a.multiBy === "ask") return null;
  const p = promptOneLine(prompt, 80);
  if (a.multiBy === "owner") return `※ 「${p}」は単一選択として出されましたが、オーナーが複数を選びました（${a.multi.length} 件）。`;
  // The wording that made it multi, as matched (one line, no control characters, bounded).
  const phrase = promptOneLine(hintPhrase ?? "", 40) || "複数選択可";
  return `※ 「${p}」は multi 指定がありませんでしたが、文面（${phrase}）に従って複数を選びました（${a.multi.length} 件）。`;
}

export interface DecisionAttachmentOptions {
  attachments?: readonly ResolvedChatAttachment[];
  attachmentBaseUrl?: string;
}

export function formatAnswerMessage(
  card: Card,
  answers: ResolvedAnswer[],
  via: string,
  note?: string,
  opts: { held?: boolean } & MessageAudience & DecisionAttachmentOptions = {},
): { subject: string; body: string } {
  const lines: string[] = [];
  const baseUrl = opts.attachmentBaseUrl ?? "/api/comment/attachment";
  const attById = new Map((opts.attachments ?? []).map((a) => [a.id, a]));
  const attachmentsFor = (a: ResolvedAnswer): ResolvedChatAttachment[] =>
    (a.attachmentIds ?? []).map((id) => attById.get(id)).filter((x): x is ResolvedChatAttachment => !!x);
  // A reply that mixes options and the owner's own words numbers every question, so the bot can tell
  // which step was answered how ("1. Q1 → [コメント] …", "2. Q2 → 選択肢A"). Pure option replies keep
  // Orca's own "問い → 答え" wording.
  const numbered = answers.some((a) => a.comment !== undefined);
  for (const a of answers) {
    const { q, choice } = a;
    const prompt = card.questions[q]?.prompt || card.question || card.title;
    if (a.comment !== undefined) {
      const stepAtts = attachmentsFor(a);
      const commentBody = a.comment || (stepAtts.length > 0 ? attachmentOnlyCommentText(stepAtts.length) : "");
      const [first = "", ...rest] = commentBody.split(/\r?\n/);
      lines.push(`${q + 1}. ${prompt} → ${COMMENT_ANSWER_TAG} ${first}`);
      for (const r of rest) lines.push(`   ${r}`);
      if (stepAtts.length > 0) {
        const block =
          opts.audience === "agent"
            ? `[添付ファイル]\n${stepAtts.map((att) => `- ${att.name} (${att.mime}, ${formatAttachmentBytes(att.size)}): ${baseUrl}/${att.id}`).join("\n")}`
            : pathFreeAttBlock(stepAtts);
        for (const bl of block.split("\n")) lines.push(`   ${bl}`);
      }
      continue;
    }
    const answer = choice.kind === "reply" ? choice.label : KIND_ANSWER[choice.kind as keyof typeof KIND_ANSWER] ?? choice.label;
    lines.push(numbered ? `${q + 1}. ${prompt} → ${answer}` : `${prompt} → ${answer}`);
  }
  const multiNotes = answers.flatMap((a) => {
    const line = multiNoteLine(card.questions[a.q]?.prompt || card.question || card.title, a, card.questions[a.q]?.multiHintPhrase);
    return line ? [line] : [];
  });
  if (multiNotes.length) lines.push(...multiNotes);
  const n = (note ?? "").trim();
  if (n) lines.push("", `ひとこと: ${n}`);
  const how = howJa(via, via === "multi" ? (answers[0]?.multi?.length ?? 1) : answers.length) + (opts.held ? "・押さえて確定" : "");
  lines.push("", `（SwipeDuck から · ${how}${n ? "＋ひとこと" : ""}）`);
  const summary = answers.map(answerLabelOf).join(" / ");
  if (opts.audience !== "agent") lines.push("", clearDirective(card.itemNumber, summary, "answer"));
  lines.push(
    "",
    machineLine({
      v: 1,
      item: card.itemNumber,
      ask: card.eventId ?? null,
      answers: answers.map((a) => {
        if (a.comment !== undefined) {
          const stepAtts = attachmentsFor(a);
          const publicAtts = stepAtts.length ? stepAtts.map((x) => attachmentView(x, baseUrl)) : undefined;
          return {
            q: a.q,
            option: null,
            label: a.comment || (stepAtts.length > 0 ? attachmentOnlyCommentText(stepAtts.length) : ""),
            via: "comment" as const,
            ...(publicAtts ? { attachments: publicAtts } : {}),
          };
        }
        return a.multi
          ? {
              q: a.q,
              option: null,
              label: a.choice.label,
              multi: true as const,
              options: a.multi.map((c) => c.replyIndex!),
              labels: a.multi.map((c) => c.label),
              ...(a.multiBy ? { multiBy: a.multiBy } : {}),
            }
          : { q: a.q, option: a.choice.replyIndex, label: a.choice.label };
      }),
      via,
      note: n || null,
    }),
  );
  const first = answers[0] ? answerShortLabelOf(answers[0]) : "";
  const subject = clip(`${orcaSubjectBrand()} 回答 #${card.itemNumber}: ${first}`, SUBJECT_MAX);
  return { subject, body: lines.join("\n") + "\n" };
}

export type BuiltDecision = { kind: "send"; subject: string; body: string; via: string; held: boolean };

/**
 * Computes whether a decision can settle without waking the agent (`record_only`) or must wake (`action_required`).
 * Safety guard: any non-empty owner `note`, any per-question free `comment`, or any selected option without
 * `wake === "none"` (including every choice in a multi-select answer) forces `"action_required"`.
 */
export function resolveDecisionHandling(
  answers: readonly ResolvedAnswer[],
  note: string,
): { handling: ResolutionHandling; onSelectDone: boolean } {
  if (note.trim().length > 0 || answers.length === 0) {
    return { handling: "action_required", onSelectDone: false };
  }
  const chosenChoices: ChoiceOption[] = [];
  for (const a of answers) {
    if (a.comment !== undefined || (a.attachmentIds && a.attachmentIds.length > 0)) {
      return { handling: "action_required", onSelectDone: false };
    }
    if (a.multi && a.multi.length > 0) chosenChoices.push(...a.multi);
    else chosenChoices.push(a.choice);
  }
  if (chosenChoices.length === 0) return { handling: "action_required", onSelectDone: false };
  if (!chosenChoices.every((c) => c.wake === "none")) {
    return { handling: "action_required", onSelectDone: false };
  }
  return { handling: "record_only", onSelectDone: chosenChoices.every((c) => c.onSelect === "done") };
}

/**
 * Turns a decision payload into the message for one card (pure; used by LIVE and SANDBOX).
 * - No `answers`: a single swipe on question 0 (any edge with a choice; an empty edge is a wall).
 * - `answers`: tap rows / sequences, all answers in one message.
 * - An irreversible choice (戻せない＋理由) is refused unless the owner held 押さえて確定.
 */
export function buildDecisionMessage(
  card: Card,
  p: DecisionPayload,
  note: string,
  opts: MessageAudience & DecisionAttachmentOptions = {},
): BuiltDecision & { answers: ResolvedAnswer[]; plan?: ReturnType<typeof planAction> } {
  let picks: AnswerPick[];
  if (p.answers === undefined) {
    const dir = p.direction as Direction;
    const choice = card.choices[dir];
    if (!choice) throw new DispatchError("wall", "no choice on that edge");
    picks = [{ q: 0, dir }];
  } else {
    picks = p.answers;
  }
  const r = resolvePicks(card, picks);
  if (!r.ok) throw new DispatchError(r.code, r.message);
  const plan = planAction(card, r.answers, p, !!opts.attachments?.length);
  const handoff = !!plan && "wakeTriggered" in plan && plan.wakeTriggered;
  const held = r.answers.some(a => (a.multi ?? [a.choice]).some(c => needsAnswerHold(c, handoff)));
  if (held && p.confirmIrreversible !== true) {
    throw new DispatchError("hold_required", "an irreversible choice needs 押さえて確定 (confirmIrreversible: true)");
  }
  const via = viaFor(picks);
  const msg = formatAnswerMessage(card, r.answers, via, note, { held, ...opts });
  return { kind: "send", ...msg, via, held, answers: r.answers, ...(plan ? { plan } : {}) };
}

/** Validates everything that does not need the card. Returns the trimmed note. */
export function checkDecisionShape(p: DecisionPayload): string {
  if (p.answers === undefined) {
    if (!DIRECTIONS.includes(p.direction as Direction)) throw new DispatchError("bad_direction", "invalid direction");
  } else {
    const bad = checkPickShape(p.answers);
    if (bad && !bad.ok) throw new DispatchError(bad.code, bad.message);
  }
  if (p.note !== undefined && typeof p.note !== "string") throw new DispatchError("bad_note", "note must be a string");
  const note = (p.note ?? "").trim();
  if (note.length > NOTE_MAX) throw new DispatchError("too_long", `note exceeds ${NOTE_MAX} chars`);
  return note;
}

function appendAttachments(lines: string[], opts: MessageAudience & DecisionAttachmentOptions): void {
  const attachments = opts.attachments ?? [];
  const baseUrl = opts.attachmentBaseUrl ?? "/api/comment/attachment";
  if (attachments.length > 0) {
    if (opts.audience === "agent") {
      const safeLines = attachments.map((a) => `- ${a.name} (${a.mime}, ${formatAttachmentBytes(a.size)}): ${baseUrl}/${a.id}`);
      lines.push("", `[添付ファイル]\n${safeLines.join("\n")}`);
    } else {
      lines.push("", pathFreeAttBlock(attachments));
    }
  }
}

/** Validated "分からん" request: reasons in screen order, de-duplicated clean words, trimmed note. */
export interface ClarifyRequest {
  /** Recomputed from `reasons`, never taken from the client. */
  reason: ClarifyReason;
  reasons: ClarifyReasonId[];
  /** Only with reason "visual". */
  visualStyle?: ClarifyVisualStyle;
  lang: ClarifyLang;
  unknownTerms: string[];
  note: string;
}

export function checkClarify(p: ClarifyPayload): ClarifyRequest {
  if (!CLARIFY_REASONS.includes(p.reason)) throw new DispatchError("bad_reason", `reason must be one of ${CLARIFY_REASONS.join(", ")}`);
  const picked: unknown = p.reasons === undefined ? [p.reason] : p.reasons;
  // `reason` alone may be a value that only older screens send.
  const allowed = p.reasons === undefined ? CLARIFY_KNOWN_IDS : CLARIFY_ACCEPTED_IDS;
  if (!Array.isArray(picked) || !picked.length || picked.length > CLARIFY_REASON_IDS.length || !picked.every((r) => allowed.includes(r))) {
    throw new DispatchError("bad_reason", `reasons must be 1 to ${CLARIFY_REASON_IDS.length} of ${CLARIFY_REASON_IDS.join(", ")}`);
  }
  const reasons = allowed.filter((r) => picked.includes(r));
  if (p.visualStyle !== undefined && !CLARIFY_VISUAL_STYLES.includes(p.visualStyle)) {
    throw new DispatchError("bad_visual", `visualStyle must be one of ${CLARIFY_VISUAL_STYLES.join(", ")}`);
  }
  const raw = p.unknownTerms ?? [];
  if (!Array.isArray(raw) || raw.length > UNKNOWN_TERMS_MAX) throw new DispatchError("bad_terms", `unknownTerms must be an array of at most ${UNKNOWN_TERMS_MAX}`);
  const terms: string[] = [];
  for (const t of raw) {
    if (typeof t !== "string") throw new DispatchError("bad_terms", "unknownTerms must be strings");
    const w = cleanWord(t);
    if (w && !terms.some((x) => sameWord(x, w))) terms.push(w);
  }
  if (p.note !== undefined && typeof p.note !== "string") throw new DispatchError("bad_note", "note must be a string");
  const note = (p.note ?? "").trim();
  if (note.length > NOTE_MAX) throw new DispatchError("too_long", `note exceeds ${NOTE_MAX} chars`);
  const hasWordsOrNote = terms.length > 0 || !!note;
  if (reasons.length === 1 && reasons[0] === "term" && !hasWordsOrNote) throw new DispatchError("empty", "pick or type at least one word (or add a note)");
  return {
    reason: legacyReason(reasons, hasWordsOrNote),
    reasons,
    ...(reasons.includes("visual") ? { visualStyle: p.visualStyle ?? "auto" } : {}),
    lang: p.lang === "en" ? "en" : "ja",
    unknownTerms: terms,
    note,
  };
}

/**
 * The "分からん" hand-off: what was unclear and the steps for the picked reasons only, then one machine line
 * (kind: clarify). The subject prefix and the `手順(…)` line stay Japanese in every language: agents may match on them.
 */
export function formatClarifyMessage(
  card: Card,
  r: ClarifyDetail & { unknownTerms: string[]; note: string },
  opts: MessageAudience & DecisionAttachmentOptions = {},
): { subject: string; body: string } {
  const en = r.lang === "en";
  const reasons = clarifyReasons(r);
  const short = shortTitle(reasons, r.lang);
  const asked = card.layers.decide || card.question || card.title;
  const lines = en
    ? [`The owner could not decide on #${card.itemNumber} "${asked}".`, "", `Reasons: ${reasonTitles(r)}`]
    : [`オーナーは #${card.itemNumber}「${asked}」が分かりませんでした。`, "", `分からない理由: ${reasonTitles(r)}`];
  if (r.unknownTerms.length) lines.push(en ? `Words not understood: ${r.unknownTerms.join(", ")}` : `分からなかった言葉: ${r.unknownTerms.join("、")}`);
  const lead = clarifyLead(r);
  const steps = clarifySteps(r);
  const clearFirst = opts.audience === "agent" ? "" : en
    ? "First clear the old Needs you by moving this item to in-progress. "
    : "まず古い Needs you を解除し、in-progress にしてください。";
  lines.push(`${en ? "" : "お願い: "}${clearFirst}${lead || steps[0]!}`);
  if (lead) lines.push(...steps.map((step, i) => `${i + 1}. ${step}`));
  if (r.unknownTerms.length) {
    const sample = r.unknownTerms[0]!;
    if (en) {
      const other = opts.audience !== "agent" ? "you can also call `fill_lexicon_note` or edit that entry" : "`fill_lexicon_note` works too";
      lines.push(`Lexicon: put \`用語: ${sample} = <one plain line>\` (or structured \`terms\`) in the new question and SwipeDuck fills the waiting 「（言い直し待ち）」 entry by itself (${other}).`);
    } else {
      lines.push(
        opts.audience !== "agent"
          ? `辞書反映: 出し直す問いに \`用語: ${sample} = <平易な1行説明>\`（または構造化 \`terms\`）を含めると、SwipeDuck が辞書の「（言い直し待ち）」を自動で埋めます（必要なら \`fill_lexicon_note\` や辞書の「（言い直し待ち）」欄を直接更新しても構いません）。`
          : `辞書反映: 出し直す問いに \`用語: ${sample} = <平易な1行説明>\`（または構造化 \`terms\`）を含めると、SwipeDuck が辞書の「（言い直し待ち）」を自動で埋めます（\`fill_lexicon_note\` でも埋められます）。`,
      );
    }
  }
  if (r.note) lines.push("", en ? `Note: ${r.note}` : `ひとこと: ${r.note}`);
  appendAttachments(lines, opts);
  lines.push("", en ? "(from SwipeDuck · 分からん)" : "（SwipeDuck から · 分からん）");
  if (opts.audience !== "agent") {
    const n = card.itemNumber;
    lines.push("", clearDirective(n, `分からん（${short}）`, "clarify", chatFirst(r)));
    const fields = en
      ? "--comment '<context>' --ask '<question?>' --option '<choice A>' --option '<choice B>'"
      : "--comment '<背景>' --ask '<問い？>' --option '<選択肢A>' --option '<選択肢B>'";
    const reissue = `\`orca bot item show ${n}\`→\`orca bot item set ${n} --status needs-you --expected-version <NEW_V> ${fields}\``;
    lines.push(en
      ? `Then use the latest version to reissue a swipeable Needs you card on the same item: ${reissue}`
      : `続いて最新のバージョンで、同じ項目にスワイプできる Needs you カードを必ず出し直す: ${reissue}`);
  }
  const hint = wikiHint(r);
  if (hint) lines.push(hint);
  lines.push("");
  const attachments = opts.attachments?.map(({ id, name, mime, kind, size }) => opts.audience === "agent"
    ? attachmentView({ id, name, mime, kind, size }, opts.attachmentBaseUrl)
    : { id, name, mime, kind, size });
  const visual = reasons.includes("visual") ? { visualStyle: r.visualStyle ?? "auto" } : {};
  lines.push(
    `swipedeck: ${JSON.stringify({ v: 1, item: card.itemNumber, ask: card.eventId ?? null, kind: "clarify", reason: r.reason, reasons, ...visual, unknownTerms: r.unknownTerms, note: r.note || null, ...(attachments?.length ? { attachments } : {}) })}`,
  );
  return { subject: clip(`${orcaSubjectBrand()} 分からん #${card.itemNumber}: ${short}`, SUBJECT_MAX), body: lines.join("\n") + "\n" };
}

/**
 * An immediate comment. With a question context (multi-question cards only, see resolveQuestionContext)
 * it starts with `対象: 2/3 問目「<prompt>」` and ends with a machine line carrying `questionContext`;
 * without one (and without attachments) the wording is exactly the legacy message.
 */
export function formatCommentMessage(
  card: Card,
  text: string,
  chips: string[],
  opts: MessageAudience & {
    questionContext?: QuestionContext | null;
    attachments?: readonly ResolvedChatAttachment[];
    attachmentBaseUrl?: string;
  } = {},
): { subject: string; body: string } {
  const ctx = opts.questionContext && opts.questionContext.total > 1 ? opts.questionContext : null;
  const attachments = opts.attachments ?? [];
  const subject = clip(`${orcaSubjectBrand()} コメント #${card.itemNumber}${ctx ? ` (${ctx.index + 1}/${ctx.total} 問目)` : ""}`, SUBJECT_MAX);
  const lines = [`オーナーが SwipeDuck で #${card.itemNumber}「${card.title}」にコメントしました。`, ""];
  if (ctx) lines.push(questionContextHeader(ctx), "");
  if (chips.length) lines.push(`- クイック指示: ${chips.join(" / ")}`);
  const trimmed = text.trim();
  if (trimmed) lines.push("", trimmed);
  else if (!chips.length && attachments.length > 0) lines.push("", attachmentOnlyCommentText(attachments.length));
  appendAttachments(lines, opts);
  if (card.eventId) lines.push("", `対象の問い: ${card.eventId}`);
  const attSummary =
    !chips.length && !trimmed && attachments.length > 0
      ? attachmentOnlyCommentText(attachments.length)
      : attachments.length > 0
        ? `(添付${attachments.length}件)`
        : "";
  const summary = [ctx ? `${ctx.index + 1}/${ctx.total}問目` : "", ...chips, trimmed, attSummary].filter(Boolean).join(" ");
  if (opts.audience !== "agent") lines.push("", clearDirective(card.itemNumber, summary, "comment"));
  if (ctx) {
    lines.push(
      "",
      `swipedeck: ${JSON.stringify({ v: 1, item: card.itemNumber, ask: card.eventId ?? null, kind: "comment", questionContext: { index: ctx.index, total: ctx.total, prompt: ctx.prompt ?? "" } })}`,
    );
  }
  return { subject, body: lines.join("\n") + "\n" };
}
