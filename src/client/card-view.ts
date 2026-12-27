// Text-first card (layers 1-3) for the SWIPEDECK Smoked Slate shell (any color scheme).
// Builds DOM strictly with textContent: nothing from a bot is ever parsed as HTML.
// Interactive controls use <button data-tap data-act=…>; main.ts routes taps through the
// gesture tracker so a swipe starting on a card control still swipes cleanly.

import { isRasterImageAttachment, type ChatAttachment } from "../shared/agent-chat";
import { COMPARE_KEYS, type AnswerPick, type Card, type ChoiceMap, type ChoiceOption, type CompareFields, type Direction, type PlainOption } from "../shared/types";
import { choiceForPick, isCommentPick, isMultiPick, multiChoice, multiSetOf, needsAnswerHold, needsHold, replyOptionsOf } from "../shared/answer";
import { extractCardUrls, parseLinkSegments, sanitizeHttpUrl } from "../shared/links";
import { extBadgeLabel, isServerAttachmentUrl } from "./chat-attachments";
import { icon, sourceIcon, directionIcon } from "./icons";
import { avatarImg, resolveAgentDisplayName } from "./avatars";
import { setHeading, typesetCard } from "./typography";
import { createAskIdCopyButton, extractInboxAskId } from "./clipboard";
import { actionCopy } from "./action-copy";
import { getLocale, t } from "./i18n";
import { renderCardMedia } from "./media-card";
import { classifyDiffLine, formatCountdown, remainingParts } from "./feature-utils";
import { renderMarkdownBlock, renderMarkdownInline } from "./markdown";
import { disconnectHorizontalEdgeFades, watchHorizontalEdgeFade } from "./scroll-edge-fade";

/** Per-card UI state: sequence step, answers so far, selected option per step, and ひとこと. */
export interface CardUi {
  showFullExplanation?: boolean;
  composingReply?: boolean;
  step: number;
  picks: Array<AnswerPick | undefined>;
  selected: Array<AnswerPick | undefined>;
  /** The entries of `selected` that nobody chose: the recommendation a question starts with. */
  preselected?: Array<AnswerPick | undefined>;
  armedMore: number | null;
  note: string;
  /** Unsaved comment-drawer text, kept across close / backdrop tap until submit, memo save or 消す. */
  draftNote?: string;
  /** Unsaved quick-chip selection, same lifetime as draftNote. */
  draftChips?: string[];
  /** Per-block <details class="card-code-block"> open state (index 0 defaults open across re-renders). */
  codeOpen?: Record<number, boolean>;
  termsOpen?: boolean;
  evidenceOpen?: boolean;
  liteExpanded?: boolean;
  /** Ask event id the step / picks / selections belong to (a newer ask on the same card resets them). */
  askEventId?: string;
  /**
   * Per-question 「コメントで答える」 drawer state, by step: `note` is the saved comment answer (if any),
   * draftNote / draftChips the unsaved words (same lifetime rules as the card's comment draft).
   */
  answerDrafts?: Array<AnswerDraft | undefined>;
  /** Saved attachment metadata per question step for 「コメントで答える」 preview & edit restore. */
  answerAttachments?: Array<ChatAttachment[] | undefined>;
  /**
   * Multi-select mode per step: true = on (owner opt-in), false = the owner switched a hint default
   * off, undefined = the question's own default (multi "ask" / "hint" = on).
   */
  multiOn?: Array<boolean | undefined>;
  /** Checked replyIndex values per step (kept while the owner flips multi mode off and on). */
  checked?: Array<number[] | undefined>;
  /** Focused row (display index) per step in multi mode: which row shows its details / takes `x`. */
  focus?: Array<number | undefined>;
}

/** The drawer slice for one question's free-comment answer (shape of voice-drawer's DrawerCardState). */
export interface AnswerDraft {
  note: string;
  draftNote?: string;
  draftChips?: string[];
  attachments?: ChatAttachment[];
}

/**
 * Binds `ui` to `card`'s current ask round. When the same card id now carries a different ask event
 * id, the multi-question step, picks, selections and armed "more" option are reset so answers from
 * an older round can never be sent with the new question. Returns true when it reset anything.
 */
export function reconcileAskRound(ui: CardUi, card: Pick<Card, "eventId">): boolean {
  const next = card.eventId || undefined;
  const prev = ui.askEventId;
  ui.askEventId = next;
  if (prev === undefined || prev === next) return false;
  ui.step = 0;
  ui.picks = [];
  ui.selected = [];
  ui.armedMore = null;
  ui.answerDrafts = [];
  ui.answerAttachments = [];
  ui.termsOpen = undefined;
  ui.evidenceOpen = false;
  ui.liteExpanded = false;
  ui.codeOpen = {};
  ui.multiOn = [];
  ui.checked = [];
  ui.focus = [];
  return true;
}

export function newCardUi(): CardUi {
  return { step: 0, picks: [], selected: [], armedMore: null, note: "" };
}

export const ARROW: Record<Direction, string> = { right: "→", left: "←", up: "↑", down: "↓" };
/** Options 5+ are tap-only: a neutral dot, so "↓" always means the down swipe. */
export const MORE_GLYPH = "·";

export function isSequence(card: Card): boolean {
  return card.kind === "sequence" && card.questions.length >= 2;
}

/** The 4 edges for the question on screen (options 1..4). An empty edge is a rubber-band wall. */
export function activeChoices(card: Card, step: number): ChoiceMap {
  return step === 0 || !card.questions[step] ? card.choices : card.questions[step]!.choices;
}

export function activeMore(card: Card, step: number): ChoiceOption[] {
  return card.questions[step]?.more ?? [];
}

export interface OptionItem {
  pick: AnswerPick;
  choice: ChoiceOption;
  num: string;
  arrow: string;
  dir?: Direction;
  moreIndex?: number;
}

/** Ordered list of selectable options for the active question step. */
export function listStepOptions(card: Card, step: number): OptionItem[] {
  const choices = activeChoices(card, step);
  const more = activeMore(card, step);
  const items: OptionItem[] = [];
  let idx = 1;
  for (const dir of ["right", "left", "up", "down"] as Direction[]) {
    const c = choices[dir];
    if (!c) continue;
    items.push({
      pick: { q: step, dir },
      choice: c,
      num: String(idx++).padStart(2, "0"),
      arrow: ARROW[dir],
      dir,
    });
  }
  more.forEach((c, i) => {
    items.push({
      pick: { q: step, more: i },
      choice: c,
      num: String(idx++).padStart(2, "0"),
      arrow: MORE_GLYPH,
      moreIndex: i,
    });
  });
  return items;
}

export function samePick(a: AnswerPick | undefined, b: AnswerPick | undefined): boolean {
  if (!a || !b) return false;
  if (isCommentPick(a) || isCommentPick(b)) return a.q === b.q && isCommentPick(a) && isCommentPick(b);
  return a.q === b.q && a.dir === b.dir && a.more === b.more;
}

/** True when the card offers the per-question 「コメントで答える」 row (multi-question cards only). */
export function offersAnswerComment(card: Card): boolean {
  return isSequence(card);
}

/** The saved free-comment answer of `step` (null when that step has none). */
export function commentAnswerOf(ui: CardUi, step: number): (AnswerPick & { comment: string }) | null {
  const p = ui.picks[step];
  return isCommentPick(p) && p.q === step ? p : null;
}

/**
 * The saved comment answer when the 「コメントで答える」 row is the selection of the step on screen
 * (the confirm pill then keeps it and moves on); null when an option row is selected instead.
 */
export function selectedCommentPick(card: Card, ui: CardUi): (AnswerPick & { comment: string }) | null {
  if (!offersAnswerComment(card)) return null;
  const saved = commentAnswerOf(ui, ui.step);
  return saved && isCommentPick(ui.selected[ui.step]) ? saved : null;
}

/** True when every question except `step` already has an answer (saving `step` completes the card). */
export function completesAllWith(card: Card, ui: CardUi, step: number): boolean {
  for (let i = 0; i < card.questions.length; i++) if (i !== step && !ui.picks[i]) return false;
  return true;
}

/** The next step without an answer after `from` (wrapping around), or null when every step has one. */
export function nextUnansweredStep(card: Card, ui: CardUi, from: number): number | null {
  const n = card.questions.length;
  for (let k = 1; k <= n; k++) {
    const i = (from + k) % n;
    if (!ui.picks[i]) return i;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Multi-select (several options of one question in one answer)
// ---------------------------------------------------------------------------

/** True when the step offers multi-select at all: 2+ of the agent's own reply options. */
export function canMulti(card: Card, step: number): boolean {
  // Opposing review verdicts have to remain mutually exclusive.
  if (card.erabo || card.links?.some(link => link.kind === "creative-review")) return false;
  return replyOptionsOf(card, step).length >= 2;
}

/** Effective multi mode of a step: the owner's toggle first, then the question's own default (ask / hint). */
export function multiActive(card: Card, ui: CardUi, step: number): boolean {
  if (!canMulti(card, step)) return false;
  const o = ui.multiOn?.[step];
  if (o !== undefined) return o;
  const src = card.questions[step]?.multi;
  return src === "ask" || src === "hint";
}

/** Checked replyIndex values of `step`, agent order, limited to the step's real reply options. */
export function checkedOf(card: Card, ui: CardUi, step: number): number[] {
  const valid = new Set(replyOptionsOf(card, step).map((c) => c.replyIndex!));
  return [...new Set(ui.checked?.[step] ?? [])].filter((i) => valid.has(i)).sort((a, b) => a - b);
}

/** The checked options of `step` as choices, agent order. */
export function checkedChoices(card: Card, ui: CardUi, step: number): ChoiceOption[] {
  const set = new Set(checkedOf(card, ui, step));
  return replyOptionsOf(card, step).filter((c) => set.has(c.replyIndex!));
}

/**
 * Rows of a step in multi mode: the agent's reply options in the exact on-screen display order
 * used by single-select (`listStepOptions`: right → left → up → down → more, reply options only).
 * Rendering, ↑/↓ focus, number keys 1–9, and x / Space all use this order so toggling multi mode
 * never makes any option jump position.
 */
export function multiRowsOf(card: Card, step: number): ChoiceOption[] {
  return listStepOptions(card, step)
    .map((it) => it.choice)
    .filter((c) => c.kind === "reply" && typeof c.replyIndex === "number");
}

/** True when a multi row shows 推奨: never for a wording-hint question whose 推奨 was only the default. */
export function multiShowsRecommended(card: Card, step: number, c: ChoiceOption): boolean {
  return !!c.recommended && !card.questions[step]?.implicitRecommended;
}

/** The multi pick of the step in view, or null when nothing is checked. */
export function multiPickOf(card: Card, ui: CardUi, step: number): (AnswerPick & { options: number[] }) | null {
  const options = checkedOf(card, ui, step);
  return options.length ? { q: step, options } : null;
}

/** Edges while the step is in multi mode: right = commit the checked set, every other edge is a wall. */
export function multiEdges(card: Card, ui: CardUi): ChoiceMap {
  const set = checkedChoices(card, ui, ui.step);
  return { right: set.length ? multiChoice(set) : null, left: null, up: null, down: null };
}

/**
 * Sequence invariant: once a step has an answer (options or comment), toggling its checkboxes keeps
 * that answer in sync — 1+ checked → `{ q, options }`, 0 checked → the step is unanswered again — so an
 * earlier pick can never be sent stale. Unanswered steps only change `checked` (the CTA / swipe saves).
 */
export function syncStepPick(card: Card, ui: CardUi, step: number): void {
  if (!isSequence(card) || !ui.picks[step]) return;
  const pick = multiPickOf(card, ui, step);
  ui.picks[step] = pick ?? undefined;
  ui.selected[step] = pick ?? undefined;
  if (ui.answerAttachments) ui.answerAttachments[step] = undefined;
  ui.picks.length = card.questions.length;
}

/** Toggles one reply option (by replyIndex) of `step`; returns the new checked state. */
export function toggleChecked(card: Card, ui: CardUi, step: number, replyIndex: number): boolean {
  if (!replyOptionsOf(card, step).some((c) => c.replyIndex === replyIndex)) return false;
  ui.checked ??= [];
  const cur = new Set(ui.checked[step] ?? []);
  const on = !cur.has(replyIndex);
  if (on) cur.add(replyIndex);
  else cur.delete(replyIndex);
  ui.checked[step] = [...cur].sort((a, b) => a - b);
  syncStepPick(card, ui, step);
  return on;
}

/**
 * Flips the owner's multi mode for `step`. Turning it off keeps the checks (they come back when it is
 * turned on again) and makes the first checked row (display order) the single selection. Nothing is sent.
 * Returns false when the step cannot be multi or the asker fixed it (`multi: true`).
 */
export function toggleMultiMode(card: Card, ui: CardUi, step: number): boolean {
  if (!canMulti(card, step) || card.questions[step]?.multi === "ask") return false;
  const turnOn = !multiActive(card, ui, step);
  ui.multiOn ??= [];
  ui.multiOn[step] = turnOn;
  // A saved comment answer is the owner's own words: flipping the mode never replaces or clears it.
  // Only a real checkbox press (toggleChecked → syncStepPick) switches the step back to options.
  const commentSaved = isCommentPick(ui.picks[step]);
  if (!turnOn) {
    if (!commentSaved) {
      // The first checked option in on-screen display order becomes the single selection.
      const checkedSet = new Set(checkedOf(card, ui, step));
      const first = checkedSet.size
        ? listStepOptions(card, step).find((it) => typeof it.choice.replyIndex === "number" && checkedSet.has(it.choice.replyIndex))
        : undefined;
      if (first) ui.selected[step] = first.pick;
      else if (isMultiPick(ui.selected[step])) ui.selected[step] = undefined;
    }
    // A saved multi answer of this step no longer matches a single-select step: it becomes unanswered.
    if (isMultiPick(ui.picks[step])) ui.picks[step] = undefined;
  } else if (!commentSaved) {
    if (isSequence(card) && ui.picks[step]) ui.picks[step] = undefined;
    syncStepPick(card, ui, step);
  }
  return true;
}

/** Resolves the currently selected option for the card's current step (defaults to first/recommended). */
export function selectedOptionFor(card: Card, ui: CardUi): OptionItem | null {
  if (selectedCommentPick(card, ui)) return null;
  if (multiActive(card, ui, ui.step)) return null;
  const items = listStepOptions(card, ui.step);
  if (!items.length) return null;
  const saved = ui.selected[ui.step];
  const found = saved ? items.find((it) => samePick(it.pick, saved)) : undefined;
  if (!found && card.erabo?.requireExplicit) return null;
  const chosen = found ?? items[0]!;
  ui.selected[ui.step] = chosen.pick;
  // The same object: a choice of the owner's own is another one, even when it is the same option.
  if (!found || saved === ui.preselected?.[ui.step]) (ui.preselected ??= [])[ui.step] = chosen.pick;
  return chosen;
}

/** The owner has answered the question in view or chosen something for it, not just been shown the recommendation. */
export function answeredByOwner(ui: CardUi): boolean {
  const chosen = ui.selected[ui.step];
  return !!ui.picks[ui.step] || (!!chosen && chosen !== ui.preselected?.[ui.step]) || !!ui.checked?.[ui.step]?.length;
}

export type ConfirmMode = "next" | "review-hold" | "direct-hold" | "tap" | "multi-empty";

/** Preview and submission must check the same individual choices, including earlier multi picks. */
export function answerHoldState(card: Card, picks: readonly AnswerPick[], note: string) {
  const handoff = !!note.trim() || picks.length > 1 || picks.some(p => isMultiPick(p) && p.options.length !== 1);
  const hardPicks = picks.filter(p => (isMultiPick(p) ? multiSetOf(card, p) ?? [] : [choiceForPick(card, p)])
    .some(c => needsAnswerHold(c, handoff)));
  return { required: hardPicks.length > 0, earlier: hardPicks.some(p => p !== picks.at(-1)) };
}

/** Determines how the primary confirm trigger behaves for the active card/step. */
export function confirmModeFor(card: Card, ui: CardUi): ConfirmMode {
  const comment = selectedCommentPick(card, ui);
  const multi = !comment && multiActive(card, ui, ui.step);
  const pick = comment ?? (multi ? multiPickOf(card, ui, ui.step) : selectedOptionFor(card, ui)?.pick);
  if (!pick) return multi ? "multi-empty" : "tap";
  if (ui.step < card.questions.length - 1) return "next";
  const prior = ui.picks.slice(0, ui.step).filter((p): p is AnswerPick => !!p);
  const hold = answerHoldState(card, [...prior, pick], ui.note);
  if (!hold.required) return "tap";
  return multi || hold.earlier ? "review-hold" : "direct-hold";
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function renderCodeBlock(block: NonNullable<Card["layers"]["codeBlocks"]>[number], index = 0, isOpen = index === 0): HTMLDetailsElement {
  const details = el("details", "card-code-block");
  details.setAttribute("data-testid", "card-code-block");
  details.dataset.codeIdx = String(index);
  details.open = isOpen;
  const summary = el("summary", "code-summary");
  summary.append(el("span", "code-label", block.label || t("code.untitled")));
  if (block.lang) summary.appendChild(el("span", "code-lang", block.lang));
  const lines = block.content.split("\n");
  summary.appendChild(el("span", "code-count", t("code.lineCount", { n: lines.length })));
  const pre = el("pre", "code-pre");
  pre.setAttribute("tabindex", "0");
  pre.setAttribute("aria-label", t("code.blockAria", { lang: block.lang || t("code.plain") }));
  const code = el("code");
  const diff = block.lang?.toLowerCase() === "diff" || lines.some((line) => line.startsWith("@@"));
  for (const line of lines) {
    const row = el("span", "code-line");
    if (diff) {
      const kind = classifyDiffLine(line);
      if (kind !== "plain") row.classList.add(`diff-${kind}`);
    }
    row.textContent = line;
    code.appendChild(row);
  }
  pre.appendChild(code);
  details.append(summary, pre);
  watchHorizontalEdgeFade(details, pre, code);
  return details;
}

/** "12/18 10:00": the card's deadline in local time (same shape in both languages). */
export function formatDeadline(expiresAt: number): string {
  const d = new Date(expiresAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** What the card does by itself at the deadline, in the owner's words. */
/** Longest option name the "if no reply" line spells out; the option itself shows the full name. */
export const TIMEOUT_LABEL_MAX = 40;

/** An option name cut to TIMEOUT_LABEL_MAX characters (code points), ending in "…" when cut. */
export function clipTimeoutLabel(label: string): string {
  const chars = Array.from(label.trim());
  return chars.length > TIMEOUT_LABEL_MAX ? `${chars.slice(0, TIMEOUT_LABEL_MAX - 1).join("").trimEnd()}…` : chars.join("");
}

export function timeoutText(timeout: NonNullable<Card["onTimeout"]>, clip = true): string {
  if (timeout.action === "recommended") {
    const labels = (timeout.labels ?? []).map((l) => (clip ? clipTimeoutLabel(l) : l.trim()));
    if (labels.length === 1) return t("card.onTimeout.recommendedOne", { label: labels[0]! });
    return t("card.onTimeout.recommendedMany", { labels: labels.join(getLocale() === "ja" ? "／" : " / ") });
  }
  if (timeout.action === "cancel") return t("card.onTimeout.cancel");
  if (timeout.action === "renotify") return t("card.onTimeout.renotify");
  // An irreversible recommendation stops like any other stop: the risk band and the option already say why.
  if (timeout.instead === "renotify") return t("card.onTimeout.stopRenotify");
  return t("card.onTimeout.stop");
}

/**
 * One line right under the decision: "If no reply: <default>" then "12/18 10:00 まで・残り 1時間 59分".
 * The two parts are flex items, so the deadline either follows on the same row or starts the next row
 * flush left (no opening bracket, no gap at the start of a row). It carries the card's countdown, so a
 * card with `onTimeout` shows its deadline here instead of beside the agent name. Going ahead on the
 * recommended option is marked; a stop stays quiet.
 */
function timeoutLine(card: Card): HTMLElement | null {
  if (!card.onTimeout || typeof card.expiresAt !== "number" || !Number.isFinite(card.expiresAt)) return null;
  const ja = getLocale() === "ja";
  const line = el("p", "timeout-line");
  line.setAttribute("data-testid", "card-on-timeout");
  line.dataset.action = card.onTimeout.action;
  const key = el("span", "tl-k", t("card.onTimeout"));
  // A narrow colon, its dots centred in their box. Japanese gives it the same space on both sides (the
  // full-width colon of the UI fonts is drawn off-centre in its em); English keeps a space after only.
  const colon = el("span", "tl-colon", ":");
  if (ja) colon.dataset.space = "even";
  key.appendChild(colon);
  const head = el("span", "tl-head");
  // A small mark says what kind of line this is (a notice, not a control): a timer when it goes ahead by
  // itself, a pause when it only stops (not the clock: that is the snooze button in the card head).
  const mark = icon(card.onTimeout.action === "recommended" ? "timer" : card.onTimeout.action === "renotify" ? "bell" : "pause");
  mark.classList.add("tl-icon");
  const value = el("span", "tl-v");
  value.append(...tightBrackets(timeoutText(card.onTimeout)));
  // A clipped option name keeps its full text on hover (the option row shows it in full too).
  if ((card.onTimeout.labels ?? []).some((l) => clipTimeoutLabel(l) !== l.trim())) {
    value.title = timeoutText(card.onTimeout, false);
  }
  head.append(mark, key, value);
  // The space between date and time is its own element so a monospace theme can narrow it (`.tl-gap`).
  const at = el("time", "tl-at");
  const [date, ...clock] = formatDeadline(card.expiresAt).split(" ");
  at.append(date!, ...(clock.length ? [el("span", "tl-gap", " "), clock.join(" ")] : []));
  at.setAttribute("datetime", new Date(card.expiresAt).toISOString());
  const countdown = el("span", "card-countdown tl-left");
  countdown.setAttribute("data-testid", "card-countdown");
  countdown.setAttribute("role", "timer");
  countdown.dataset.format = "units";
  updateCountdownBadge(countdown, card.expiresAt);
  const when = el("span", "tl-when");
  // A full-width middle dot, trimmed in CSS to the same space as between a number and a kana (`.tl-sep-ja`).
  if (ja) when.append(at, "まで", el("span", "tl-sep tl-sep-ja", "・"), countdown);
  else when.append("until ", at, el("span", "tl-sep", " · "), countdown);
  line.append(head, when);
  return line;
}

/** Full-width brackets that carry half an em of their own space on the outer side. */
const OPEN_BRACKETS = "「『（【〔";
const CLOSE_BRACKETS = "」』）】〕";

/** An option name this short never wraps: it moves to the next row whole, brackets included. */
const QUOTE_NOWRAP_MAX = 16;
/** A run this long with no space or CJK letter (DEPLOY_PRODUCTION_RELEASE_…) wraps anywhere inside the brackets. */
const UNBROKEN_RUN = /[^\s\u3000-\u9fff\uff00-\uffef]{16,}/;

/**
 * Text with each full-width bracket in its own span, so CSS can take back the space the bracket carries
 * outside its ink (`.tl-open` / `.tl-close`), and each outermost 「…」 (the option name) in one
 * `.tl-quote`, so a row never starts with the closing bracket: a short name stays whole
 * (`data-fit="short"`), a long one wraps inside its brackets (`data-wrap="anywhere"` when it has no
 * break opportunity of its own). The text itself is unchanged.
 */
export function tightBrackets(text: string): Node[] {
  const out: Node[] = [];
  let quote: HTMLElement | null = null;
  let inner = "";
  let depth = 0;
  let run = "";
  const flush = () => {
    if (!run) return;
    (quote ?? { append: (n: Node) => out.push(n) }).append(document.createTextNode(run));
    run = "";
  };
  for (const ch of text) {
    const open = OPEN_BRACKETS.includes(ch);
    const close = CLOSE_BRACKETS.includes(ch);
    if (!open && !close) {
      run += ch;
      if (quote) inner += ch;
      continue;
    }
    flush();
    if (open && depth === 0) {
      quote = el("span", "tl-quote");
      inner = "";
    } else if (quote && depth > 0) inner += ch;
    const mark = el("span", open ? "tl-open" : "tl-close", ch);
    if (quote) quote.append(mark);
    else out.push(mark);
    depth = Math.max(0, depth + (open ? 1 : -1));
    if (close && depth === 0 && quote) {
      if (Array.from(inner).length <= QUOTE_NOWRAP_MAX) quote.dataset.fit = "short";
      else if (UNBROKEN_RUN.test(inner)) quote.dataset.wrap = "anywhere";
      out.push(quote);
      quote = null;
    }
  }
  flush();
  // An unclosed bracket keeps its text as it is.
  if (quote) out.push(quote);
  return out;
}

/** Narrow no-break space: keeps "残り 1時間 59分" one tight group that never breaks apart. */
const NNBSP = "\u202F";

export function updateCountdownBadge(badge: HTMLElement, expiresAt: number, now = Date.now()): void {
  const remaining = expiresAt - now;
  if (badge.dataset.format === "units") {
    // Numbers first: each number in its own element, units beside it ("残り 1時間 59分", "29分 05秒"),
    // the same colour as the units; only the weight sets the numbers apart.
    const parts = remainingParts(expiresAt, getLocale(), now);
    if (!parts) badge.textContent = formatCountdown(expiresAt, getLocale(), now);
    else {
      // Narrow spaces between the parts, so the countdown reads as one group (also in monospace).
      // Each gap is its own element so a monospace theme can narrow it further (`.cd-gap`).
      const prefix = parts.prefix.trimEnd();
      const gap = () => el("span", "cd-gap", NNBSP);
      badge.replaceChildren(
        ...(prefix ? [prefix, gap()] : []),
        ...parts.units.flatMap(([n, unit], i) => [...(i ? [gap()] : []), el("b", "cd-n", n), unit]),
        ...(parts.suffix ? [parts.suffix] : []),
      );
    }
    badge.setAttribute("aria-label", badge.textContent ?? "");
  } else badge.textContent = formatCountdown(expiresAt, getLocale(), now);
  badge.dataset.urgent = String(remaining > 0 && remaining <= 60_000);
  badge.dataset.expired = String(remaining <= 0);
}

function tapButton(act: string, cls: string, text: string, label: string, testid = `card-${act}-btn`): HTMLButtonElement {
  const b = el("button", cls, text);
  b.type = "button";
  b.dataset.tap = "";
  b.dataset.act = act;
  b.setAttribute("data-testid", testid);
  b.setAttribute("aria-label", label);
  return b;
}

/**
 * Text with http(s) URLs as real links that open in a new tab. DOM only (never innerHTML): plain
 * parts are text nodes; line breaking is left to CSS (word-break: auto-phrase; overflow-wrap: anywhere).
 */
export function appendRichText(parent: HTMLElement, raw: string): void {
  for (const seg of parseLinkSegments(raw)) {
    if (seg.kind === "text") {
      parent.appendChild(document.createTextNode(seg.text));
      continue;
    }
    const a = el("a", "inline-link", seg.text);
    a.href = seg.href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.title = `${seg.href} (${t("common.openNewTab")})`;
    a.setAttribute("data-testid", "inline-link");
    parent.appendChild(a);
  }
}

function externalIcon(): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ["M14 4h6v6", "M20 4l-9 9", "M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"]) {
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

/** One-tap pills for every URL of the active ask + card.links (null when there are none). */
export function cardLinksStrip(card: Card): HTMLElement | null {
  const urls = extractCardUrls(card);
  if (!urls.length) return null;
  const nav = el("nav", "card-links");
  nav.setAttribute("data-testid", "card-links");
  nav.setAttribute("aria-label", `${t("original.links")} (${t("common.openNewTab")})`);
  for (const u of urls) {
    const a = el("a", "card-link-pill");
    a.href = u.href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.title = u.href.includes("#t=") ? u.label : u.href;
    a.setAttribute("data-testid", "card-link-pill");
    a.setAttribute("aria-label", `${u.label} (${t("common.openNewTab")})`);
    a.append(externalIcon(), el("span", "clp-text", u.label));
    nav.appendChild(a);
  }
  return nav;
}

export function reversibleText(p: PlainOption | undefined): string | null {
  if (!p) return null;
  if (p.reversible === "no") return t("common.reversible.no");
  if (p.reversible === "yes") return t("common.reversible.yes");
  return null;
}

/** The options of `step` to line up in a comparison table, or null when the asker gave nothing to compare. */
export function compareItemsOf(card: Card, step: number): OptionItem[] | null {
  if (card.erabo) return null;
  const items = listStepOptions(card, step).filter((it) => it.choice.kind === "reply");
  if (items.length < 2) return null;
  return items.some((it) => COMPARE_KEYS.some((key) => it.choice.plain?.[key])) ? items : null;
}

/** One row of the table. An option that only says `effect` still fills the "changes" row with it. */
export function compareValue(c: ChoiceOption, key: keyof CompareFields): string | undefined {
  return key === "change" ? (c.plain?.change ?? c.plain?.effect) : c.plain?.[key];
}

/** Columns fit up to this many options on a phone; more are listed under each row heading instead. */
const COMPARE_COLUMNS_MAX = 3;

/**
 * An option name with a long run that has no break opportunity (DEPLOY_PRODUCTION_…, XXXX…) is cut to a
 * few rows by CSS (`data-unbroken`), so it can never push the other options off the card; the full
 * name stays in the text (screen readers, 原文) and in the tooltip.
 */
function optionNameEl(cls: string, label: string): HTMLElement {
  const span = el("span", cls, label);
  if (UNBROKEN_RUN.test(label)) {
    span.dataset.unbroken = "true";
    span.title = label;
  }
  return span;
}

function compareOptionName(item: OptionItem): HTMLElement {
  const name = el("span", "cmp-opt");
  const mark = el("span", "cmp-mark");
  mark.setAttribute("aria-hidden", "true");
  if (item.dir) mark.appendChild(directionIcon(item.dir, item.arrow));
  else mark.textContent = item.num;
  name.append(mark, optionNameEl("cmp-label", item.choice.label));
  return name;
}

/**
 * A number with its unit, and the short kanji or katakana word right before it when there is one, written
 * with spaces: 金曜 17 時に, 設定 5 分, 30 分, 2 か所に, 1,234,567 円, −12.5 万円、. The piece starts where a
 * phrase starts (after a kana such as の, never inside a katakana word, a range such as 10-20 or a code
 * such as ABC123), takes at most four letters before the number, keeps the sign and every separator of the
 * number, and ends with the unit, at most one particle and any closing punctuation right after it, so the
 * cell breaks between phrases, never inside a number, and no row starts with 、 or ）.
 */
const NUMBER_PHRASE = /(?:(?<![\p{Script=Han}\p{Script=Katakana}ー])[\p{Script=Han}\p{Script=Katakana}ー]{1,4} |(?<![\dA-Za-z０-９.,:\/〜~+±−-]))[（「『]?[-−+±]?\d+(?:[.,:]\d+)* (?:[\p{Script=Han}\p{Script=Katakana}ー]{1,3}(?![\p{Script=Han}\p{Script=Katakana}ー])|[かヶ]所)[にのでがはとへもや]?[、。，．）」』]*/gu;


/** The pieces of `text` that a comparison cell keeps together (`.cmp-num`), in order. */
export function numberPhrasesOf(text: string): string[] {
  return Array.from(text.matchAll(NUMBER_PHRASE), (m) => m[0]);
}

/**
 * Keeps each number with the words on either side (`.cmp-num`, no break inside), so a cell breaks after
 * 「、」 rather than between 金曜 and 17 時; CSS also narrows the spaces in it where a monospace face
 * makes them a whole cell wide. Only the direct text of the cell; the text itself is unchanged.
 */
function keepNumberPhrases(cell: HTMLElement): void {
  for (const node of Array.from(cell.childNodes)) {
    if (node.nodeType !== 3) continue;
    const text = node.textContent ?? "";
    NUMBER_PHRASE.lastIndex = 0;
    if (!NUMBER_PHRASE.test(text)) continue;
    NUMBER_PHRASE.lastIndex = 0;
    let at = 0;
    for (const m of text.matchAll(NUMBER_PHRASE)) {
      if (m.index! > at) cell.insertBefore(document.createTextNode(text.slice(at, m.index)), node);
      cell.insertBefore(el("span", "cmp-num", m[0]), node);
      at = m.index! + m[0].length;
    }
    if (at < text.length) cell.insertBefore(document.createTextNode(text.slice(at)), node);
    cell.removeChild(node);
  }
}

function compareCell(item: OptionItem, key: keyof CompareFields, recommended: boolean): HTMLTableCellElement {
  const td = el("td", recommended ? "is-rec" : undefined);
  const value = compareValue(item.choice, key);
  if (value) {
    appendRichText(td, value);
    keepNumberPhrases(td);
  }
  else {
    const none = el("span", "cmp-none", "—");
    none.setAttribute("role", "img");
    none.setAttribute("aria-label", t("card.compare.empty"));
    td.appendChild(none);
  }
  return td;
}

export function compareTable(card: Card, step: number, items: OptionItem[]): HTMLElement {
  const columns = items.length <= COMPARE_COLUMNS_MAX;
  const rows = COMPARE_KEYS.filter((key) => items.some((it) => compareValue(it.choice, key)));
  const isRec = (it: OptionItem) => !!it.choice.recommended && !card.questions[step]?.implicitRecommended;
  const box = el("div", "cmp-box md-scroll-frame");
  const scroller = el("div", "cmp-scroll md-scroll");
  const table = el("table", `cmp-table ${columns ? "cols" : "rows"}`);
  table.setAttribute("data-testid", "option-compare");
  table.dataset.options = String(items.length);
  table.setAttribute("aria-label", t("card.compare.aria"));
  if (columns) {
    const group = el("colgroup");
    group.appendChild(el("col", "cmp-key-col"));
    for (const _ of items) group.appendChild(el("col"));
    const head = el("thead");
    const tr = el("tr");
    tr.appendChild(el("td"));
    for (const it of items) {
      const th = el("th", isRec(it) ? "is-rec" : undefined);
      th.scope = "col";
      th.appendChild(compareOptionName(it));
      tr.appendChild(th);
    }
    head.appendChild(tr);
    const body = el("tbody");
    for (const key of rows) {
      const line = el("tr");
      line.dataset.row = key;
      const th = el("th", "cmp-key", t(`card.compare.${key}`));
      th.scope = "row";
      line.appendChild(th);
      for (const it of items) line.appendChild(compareCell(it, key, isRec(it)));
      body.appendChild(line);
    }
    table.append(group, head, body);
  } else {
    for (const key of rows) {
      const body = el("tbody");
      body.dataset.row = key;
      const title = el("tr");
      const th = el("th", "cmp-key", t(`card.compare.${key}`));
      th.scope = "rowgroup";
      th.colSpan = 2;
      title.appendChild(th);
      body.appendChild(title);
      for (const it of items) {
        const line = el("tr", isRec(it) ? "is-rec" : undefined);
        const name = el("th");
        name.scope = "row";
        name.appendChild(compareOptionName(it));
        line.append(name, compareCell(it, key, false));
        body.appendChild(line);
      }
      table.appendChild(body);
    }
  }
  scroller.appendChild(table);
  box.appendChild(scroller);
  watchHorizontalEdgeFade(box, scroller, table);
  return box;
}

function beforeAfterPanel(before: string, after: string): HTMLElement {
  const box = el("div", "cmp-box cmp-ba");
  box.setAttribute("data-testid", "before-after");
  for (const [key, text] of [["before", before], ["after", after]] as const) {
    const side = el("div", `cmp-ba-side is-${key}`);
    const body = el("p", "cmp-ba-text");
    appendRichText(body, text);
    keepNumberPhrases(body);
    side.append(el("span", "cmp-key", t(`card.compare.${key}`)), body);
    box.appendChild(side);
  }
  return box;
}

/** "What differs" on the card surface: now / after only (the option comparison table lives in the 原文 sheet). */
export function comparisonBlock(card: Card, _step?: number): HTMLElement | null {
  const { before, after } = card.layers;
  if (!(before && after)) return null;
  const sec = el("section", "cmp");
  sec.setAttribute("data-testid", "card-compare");
  sec.appendChild(beforeAfterPanel(before, after));
  return sec;
}

/**
 * Compact 1-line summary for unselected options so all 4 rows stay clean and scannable.
 * `tabled`: the comparison table in the 原文 sheet holds the compare fields, so the card row stays compact.
 */
function compactSummaryText(c: ChoiceOption, tabled: boolean): string {
  const p = c.plain;
  const parts: string[] = [];
  if (tabled) {
    // What the table has no cell for stays on the row: the agent's own step, your part, why it can't be undone.
    if (p?.botDoes && !p.change && !p.effect) parts.push(p.botDoes);
    if (p?.youDo) parts.push(p.youDo);
    if (!parts.length && p?.why) parts.push(p.why);
    return parts.join(" · ");
  }
  if (p?.change || p?.effect) parts.push((p.change ?? p.effect)!);
  else if (p?.botDoes) parts.push(p.botDoes);
  else if (!p && c.detail) parts.push(c.detail);
  if (p?.youDo) parts.push(p.youDo);
  if (!parts.length && p?.why) parts.push(p.why);
  return parts.join(" · ");
}

/** Full structured lines for the selected option (strictly neutral monochrome ink — zero red body text). */
function plainLines(c: ChoiceOption, tabled: boolean): HTMLElement[] {
  const out: HTMLElement[] = [];
  const p = c.plain;
  const line = (k: string, v: string, cls = "") => {
    const extra = cls.trim();
    const row = el("p", extra ? `opt-line ${extra}` : "opt-line");
    row.append(el("strong", "opt-k", k), document.createTextNode(v));
    out.push(row);
  };
  if (tabled) {
    // The table shows `effect` itself when there is no `change`; with both, `effect` is extra.
    if (p?.change && p.effect) line(t("card.effect"), p.effect);
  } else {
    if (p) for (const key of COMPARE_KEYS) {
      const value = p[key];
      if (value) line(t(`card.compare.${key}`), value);
    }
    if (p?.effect) line(t("card.effect"), p.effect, "effect-line");
    else if (!p && c.detail) line(t("card.effect"), c.detail, "effect-line");
  }
  if (p?.botDoes) line("Bot", p.botDoes);
  if (p?.youDo) line(t("card.you"), p.youDo, /何もしない|nothing/i.test(p.youDo) ? "none" : "you");
  return out;
}

/**
 * Why the selected option cannot be undone, inside that option's own row in every theme: a lock, then
 * 「戻せない理由:」 and the reason, so it never reads as the reason for 推奨 or as a note on the next option.
 */
function whyNote(c: ChoiceOption): HTMLElement | null {
  const p = c.plain;
  if (p?.reversible !== "no" || !p.why) return null;
  const row = el("p", "opt-line why opt-why");
  row.setAttribute("role", "note");
  row.setAttribute("data-testid", "opt-why");
  const lock = icon("lock");
  lock.classList.add("opt-why-icon");
  lock.setAttribute("aria-hidden", "true");
  row.append(lock, el("strong", "opt-k", t("card.reason")), el("span", "opt-why-text", p.why));
  return row;
}

/** Legacy wake hints on Orca still use the normal handoff. */
function isRecordOnlyCard(card: Card): boolean {
  return card.id.startsWith("inbox:");
}

function optionWakeBadge(card: Card, ui: CardUi, c: ChoiceOption): HTMLElement | null {
  if (!previewAllowed(card, ui)) return null;
  if (!c.action && (!isRecordOnlyCard(card) || c.wake !== "none")) return null;
  const badge = el("span", "opt-wake", c.action ? actionCopy(c.action.id).badge :
    t(c.onSelect === "done" ? "card.wakeDone" : "card.wakeRecordOnly"));
  badge.setAttribute("data-testid", "opt-wake-badge");
  return badge;
}

function previewAllowed(card: Card, ui: CardUi): boolean {
  if (ui.note.trim() || ui.composingReply || multiActive(card, ui, ui.step) || selectedCommentPick(card, ui)) return false;
  if (!isSequence(card)) return true;
  // The active selection can already have replaced its saved comment without advancing the step.
  const otherPicks = ui.picks.filter((_, i) => i !== ui.step);
  if (otherPicks.some(p => isCommentPick(p) || (isMultiPick(p) && p.options.length !== 1))) return false;
  const sets = card.questions.map((_, index) => replyOptionsOf(card, index));
  if (!sets.some(set => set.some(c => c.action))) return true;
  return sets.every(set => set.some(c => c.action) && set.every(c => !c.action || c.action.id === "record_only")) &&
    otherPicks.every(p => !p || choiceForPick(card, p)?.action?.id === "record_only");
}

/**
 * Preview of whether confirming right now settles as record-only ("done" | "only") or wakes the agent (null).
 * Mirrors the server safety guard: any owner note, any free-comment answer, or any non-wake:none choice reverts to null.
 */
function recordOnlyConfirmPreview(card: Card, ui: CardUi): "done" | "only" | null {
  if (!isRecordOnlyCard(card) || !previewAllowed(card, ui)) return null;
  const chosen: ChoiceOption[] = [];
  if (isSequence(card)) {
    for (let s = 0; s < card.questions.length; s++) {
      if (s === ui.step) continue;
      const pick = ui.picks[s];
      if (!pick || isCommentPick(pick)) return null;
      if (isMultiPick(pick)) {
        const opts = replyOptionsOf(card, s);
        for (const idx of pick.options) {
          const found = opts.find((o) => o.replyIndex === idx);
          if (!found) return null;
          chosen.push(found);
        }
      } else {
        const c = choiceForPick(card, pick);
        if (!c) return null;
        chosen.push(c);
      }
    }
  }
  if (multiActive(card, ui, ui.step)) {
    const idxs = checkedOf(card, ui, ui.step);
    if (!idxs.length) return null;
    const opts = replyOptionsOf(card, ui.step);
    for (const idx of idxs) {
      const found = opts.find((o) => o.replyIndex === idx);
      if (!found) return null;
      chosen.push(found);
    }
  } else {
    const sel = selectedOptionFor(card, ui);
    if (!sel) return null;
    chosen.push(sel.choice);
  }
  if (chosen.length === 0 || !chosen.every((c) => c.wake === "none")) return null;
  return chosen.every((c) => c.onSelect === "done") ? "done" : "only";
}

function optionHead(card: Card, ui: CardUi, item: OptionItem, selected: boolean): HTMLElement {
  const c = item.choice;
  const head = el("div", "opt-head");
  const left = el("div", "opt-head-l");
  const marker = el("span", item.dir ? "opt-ar d-" + item.dir : "opt-more");
  marker.setAttribute("aria-hidden", "true");
  if (item.dir) marker.appendChild(directionIcon(item.dir, item.arrow));
  else marker.textContent = item.arrow;
  left.append(el("span", "opt-num", item.num), marker, optionNameEl("opt-label", c.label));
  if (needsHold(c) && selected) {
    const dot = el("span", "opt-sel-dot");
    dot.setAttribute("aria-hidden", "true");
    left.appendChild(dot);
  }
  const right = el("div", "opt-head-r");
  if (c.recommended) right.appendChild(el("span", "opt-rec", t("card.recommended")));
  const wakeBadge = optionWakeBadge(card, ui, c);
  if (wakeBadge) right.appendChild(wakeBadge);
  const rev = reversibleText(c.plain);
  if (rev) {
    const isNo = c.plain!.reversible === "no";
    const badge = el("span", `opt-rev ${isNo ? "no" : "yes"}`);
    if (isNo) {
      const tick = el("span", "rev-tick");
      tick.setAttribute("aria-hidden", "true");
      badge.append(tick, icon("lock"));
      badge.title = rev;
    }
    badge.appendChild(document.createTextNode(rev));
    right.appendChild(badge);
  }
  const radio = el("span", "opt-radio");
  radio.setAttribute("aria-hidden", "true");
  if (selected) radio.appendChild(icon("check"));
  head.append(left, right, radio);
  return head;
}

function checkSvg(): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  const poly = document.createElementNS(NS, "polyline");
  poly.setAttribute("points", "5 12.5 10 17.5 19 7");
  poly.setAttribute("stroke-linecap", "round");
  poly.setAttribute("stroke-linejoin", "round");
  svg.appendChild(poly);
  return svg;
}

/** 14px rounded-square check box (filled with a check when checked). */
function checkBox(): HTMLElement {
  const box = el("span", "opt-check");
  box.setAttribute("aria-hidden", "true");
  box.appendChild(checkSvg());
  return box;
}

/**
 * The hairline row above the option list: the multi-select badge (`複数選択 · 2/6`), the 単一に戻す
 * switch for a wording-based default, or the owner's opt-in `複数選択` pill on a single-select step.
 * Null (nothing rendered) when the step has fewer than 2 reply options.
 */
export function optionsHead(card: Card, ui: CardUi): HTMLElement | null {
  if (!canMulti(card, ui.step)) return null;
  const src = card.questions[ui.step]?.multi;
  const active = multiActive(card, ui, ui.step);
  const head = el("div", `opts-head${active ? " is-multi" : ""}`);
  head.setAttribute("data-testid", "opts-head");
  if (active) {
    const n = checkedOf(card, ui, ui.step).length;
    const total = listStepOptions(card, ui.step).filter((it) => typeof it.choice.replyIndex === "number").length;
    const hint = src === "hint" && ui.multiOn?.[ui.step] === undefined;
    const badge = el("span", "opts-multi-badge", !hint && src !== "ask" && !isSequence(card) && total <= 4
      ? n + "/" + total
      : t(hint ? "card.multiBadgeHint" : "card.multiBadge", { n, total }));
    badge.setAttribute("data-testid", "opts-multi-badge");
    if (src === "hint" && card.questions[ui.step]?.multiHintPhrase) badge.title = card.questions[ui.step]!.multiHintPhrase!;
    badge.setAttribute("aria-live", "polite");
    head.appendChild(badge);
    if (src !== "ask") {
      const back = tapButton("toggle-multi", "opts-multi-pill is-on", t(src === "hint" ? "card.multiBackToSingle" : "card.multiToggle"), t("card.multiToggleOffAria"), "opts-multi-toggle");
      back.setAttribute("aria-pressed", "true");
      back.prepend(checkBox());
      head.appendChild(back);
    }
    return head;
  }
  const pill = tapButton("toggle-multi", "opts-multi-pill", t("card.multiToggle"), t("card.multiToggleAria"), "opts-multi-toggle");
  pill.setAttribute("aria-pressed", "false");
  pill.prepend(checkBox());
  head.appendChild(pill);
  return head;
}

/** Keep the outcome of every option legible in both modes. Extra cost and
 * reversibility fields still use the full selected-option rendering. */
function appendImpact(btn: HTMLElement, c: ChoiceOption, tabled: boolean): void {
  if (tabled) return;
  const impact = c.plain?.change || c.plain?.effect || (!c.plain && c.detail) || "";
  if (!impact || impact === c.label) return;
  btn.append(el("span", "choice-impact", impact));
  btn.setAttribute("aria-label", btn.getAttribute("aria-label") + " " + impact);
}

/** Lite keeps the reason on every irreversible row, even before a selection. */
function appendOptionDetails(btn: HTMLElement, choice: ChoiceOption, tabled: boolean, active: boolean, lite: boolean): void {
  if (active || lite) {
    const lines = plainLines(choice, tabled);
    if (lines.length) {
      const details = el("div", "opt-details");
      details.append(...lines);
      btn.appendChild(details);
    }
    const why = whyNote(choice);
    if (why) {
      btn.appendChild(why);
      if (lite) btn.setAttribute("aria-label", btn.getAttribute("aria-label") + " " + why.textContent);
    }
  } else {
    const summary = compactSummaryText(choice, tabled);
    if (summary) btn.appendChild(el("p", "opt-compact", summary));
  }
}

/** Multi-select rows: check boxes (no swipe arrows), any number checked, the focused row shows its details. */
function multiOptionList(card: Card, ui: CardUi, compact: boolean, lite: boolean): HTMLElement {
  const rows = multiRowsOf(card, ui.step);
  const checked = new Set(checkedOf(card, ui, ui.step));
  const focus = ui.focus?.[ui.step];
  const ol = el("ol", `opts${compact ? " compact" : ""}`);
  ol.dataset.select = "multi";
  const compare = !isSequence(card) && rows.length <= 4;
  const tabled = !!compareItemsOf(card, ui.step);
  if (compare) {
    ol.classList.add("direction-set");
  }
  ol.setAttribute("data-testid", "layer2");
  ol.setAttribute("role", "group");
  ol.setAttribute("aria-label", t("card.multiListAria"));
  rows.forEach((c, idx) => {
    const on = checked.has(c.replyIndex!);
    const showRec = multiShowsRecommended(card, ui.step, c);
    const focused = focus === idx;
    const li = el("li", "opt-item");
    const btn = el("button", `opt multi${needsHold(c) ? " hard" : ""}${on ? " is-checked" : ""}${focused ? " is-focused" : ""}`);
    btn.type = "button";
    btn.dataset.tap = "";
    btn.dataset.act = "toggle-check";
    btn.dataset.reply = String(c.replyIndex);
    btn.dataset.idx = String(idx);
    btn.setAttribute("role", "checkbox");
    btn.setAttribute("aria-checked", String(on));
    btn.setAttribute("data-testid", `opt-check-${c.replyIndex}`);
    btn.setAttribute(
      "aria-label",
      `${String(idx + 1).padStart(2, "0")} ${c.label}${showRec ? ` (${t("card.recommended")})` : ""}${needsHold(c) ? ` (${t("common.reversible.no")})` : ""}`,
    );
    const head = el("div", "opt-head");
    const left = el("div", "opt-head-l");
    left.append(checkBox(), el("span", "opt-num", String(idx + 1).padStart(2, "0")), optionNameEl("opt-label", c.label));
    if (needsHold(c) && on) {
      const dot = el("span", "opt-sel-dot");
      dot.setAttribute("aria-hidden", "true");
      left.appendChild(dot);
    }
    const right = el("div", "opt-head-r");
    if (showRec) right.appendChild(el("span", "opt-rec", t("card.recommended")));
    const wakeBadge = optionWakeBadge(card, ui, c);
    if (wakeBadge) right.appendChild(wakeBadge);
    const rev = reversibleText(c.plain);
    if (rev) {
      const isNo = c.plain!.reversible === "no";
      const badge = el("span", `opt-rev ${isNo ? "no" : "yes"}`);
      if (isNo) {
        const tick = el("span", "rev-tick");
        tick.setAttribute("aria-hidden", "true");
        badge.append(tick, icon("lock"));
        badge.title = rev;
      }
      badge.appendChild(document.createTextNode(rev));
      right.appendChild(badge);
    }
    head.append(left, right);
    btn.appendChild(head);
    if (compare) {
      const box = btn.querySelector(".opt-check");
      if (box) btn.prepend(box);
      if (!lite) appendImpact(btn, c, tabled);
    }
    appendOptionDetails(btn, c, tabled, focused, lite);
    li.appendChild(btn);
    ol.appendChild(li);
  });
  if (offersAnswerComment(card)) ol.appendChild(answerCommentRow(card, ui));
  return ol;
}

/** Layer 2 for the question on screen: selectable option rows (arrow + mono index 01-04). */
function optionList(card: Card, ui: CardUi, compact: boolean, lite: boolean): HTMLElement {
  if (multiActive(card, ui, ui.step)) return multiOptionList(card, ui, compact, lite);
  const items = listStepOptions(card, ui.step);
  const active = selectedOptionFor(card, ui);
  const ol = el("ol", `opts${compact ? " compact" : ""}`);
  ol.setAttribute("data-testid", "layer2");
  ol.setAttribute("role", "listbox");
  ol.setAttribute("aria-label", t("card.optionsAria"));

  const compare = !card.erabo && !isSequence(card) && (!compact || items.length <= 4);
  if (compare) ol.classList.add("direction-set");
  const tabled = !!compareItemsOf(card, ui.step);

  for (const item of items) {
    const selected = !!active && samePick(active.pick, item.pick);
    const li = el("li", "opt-item");
    const btn = el("button", `opt${item.dir ? ` d-${item.dir}` : " more"}${needsHold(item.choice) ? " hard" : ""}${selected ? " is-selected" : ""}`);
    btn.type = "button";
    btn.dataset.tap = "";
    btn.dataset.act = "select-opt";
    btn.dataset.q = String(item.pick.q);
    if (item.dir) btn.dataset.dir = item.dir;
    if (item.moreIndex !== undefined) btn.dataset.more = String(item.moreIndex);
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", String(selected));
    btn.setAttribute("data-testid", item.dir ? `opt-${item.dir}` : `opt-more-${item.moreIndex}`);
    btn.setAttribute("aria-label", `${item.num} ${item.choice.label}${item.choice.recommended ? ` (${t("card.recommended")})` : ""}${needsHold(item.choice) ? ` (${t("common.reversible.no")})` : ""}`);
    btn.appendChild(optionHead(card, ui, item, selected));
    if (item.dir) btn.setAttribute("aria-label", t("drag." + item.dir) + " " + btn.getAttribute("aria-label"));
    if (compare) {
      const key = btn.querySelector(".opt-ar, .opt-more");
      if (key) btn.prepend(key);
      if (!lite) appendImpact(btn, item.choice, tabled);
    }

    const copy = item.choice.replyIndex==null ? undefined : card.erabo?.options[item.choice.replyIndex];
    if(copy && card.erabo){
      const full = showFullExplanation(card,ui);
      const subtitle = el("span","erabo-copy",full ? copy.source : copy.summary);
      btn.append(subtitle);
      btn.setAttribute("aria-label",btn.getAttribute("aria-label")+"　"+subtitle.textContent);
    }
    appendOptionDetails(btn, item.choice, tabled, selected, lite);
    li.appendChild(btn);
    ol.appendChild(li);
  }
  if (offersAnswerComment(card)) ol.appendChild(answerCommentRow(card, ui));
  return ol;
}

function commentIcon(): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("oc-icon");
  for (const d of ["M20 12.5a7.5 7.5 0 0 1-11.2 6.5L4 20l1.1-4.3A7.5 7.5 0 1 1 20 12.5Z", "M9 11h6", "M9 14.2h3.6"]) {
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

function attachOnlyLabel(n: number): string {
  return t(n === 1 ? "card.answerCommentAttachOnlyOne" : "card.answerCommentAttachOnly", { n });
}

/** One line preview of a saved comment answer (whitespace collapsed). */
export function commentPreview(text: string, max = 80): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
}

/** Compact attachment preview strip for a saved per-question comment answer (card row & 原文 sheet). */
function renderCommentAttachmentStrip(
  atts: readonly ChatAttachment[],
  fallbackCount: number,
  cls: string,
  testid: string,
): HTMLElement | null {
  const count = atts.length || fallbackCount;
  if (count <= 0) return null;
  const strip = el("div", cls);
  strip.setAttribute("data-testid", testid);
  if (atts.length > 0) {
    // Budget visible items inside the compact card button strip (raster thumb = 1 slot, file chip = 2 slots, max 4 slots)
    // so `+N` remains visible on 390px/412px mobile without horizontal scrolling inside a <button>.
    let usedSlots = 0;
    let shown = 0;
    for (const att of atts) {
      const url = att.url ?? `/api/comment/attachment/${att.id}`;
      const isThumb = isRasterImageAttachment(att) && isServerAttachmentUrl(url);
      const cost = isThumb ? 1 : 2;
      if (shown > 0 && usedSlots + cost > 4) break;
      usedSlots += cost;
      shown++;
      if (isThumb) {
        const wrap = el("span", "oc-att-thumb");
        const img = document.createElement("img");
        img.src = url;
        img.alt = att.name;
        img.loading = "lazy";
        img.decoding = "async";
        img.draggable = false;
        wrap.appendChild(img);
        strip.appendChild(wrap);
      } else {
        const chip = el("span", "oc-att-chip");
        chip.append(el("span", "oc-att-ext", extBadgeLabel(att.name, att.kind)), el("span", "oc-att-name", att.name));
        strip.appendChild(chip);
      }
    }
    if (atts.length > shown) strip.appendChild(el("span", "oc-att-more", `+${atts.length - shown}`));
  } else {
    strip.appendChild(el("span", "oc-att-more", t("card.answerCommentAttachCount", { n: count })));
  }
  return strip;
}

/**
 * 「コメントで答える」: the last row of a multi-question card's option list. Tapping it opens the
 * comment drawer in per-question answer mode. Once answered it shows a preview and an edit cue.
 * It is a tap row only: swipes and arrow keys always pick the 4 edge options.
 */
function answerCommentRow(card: Card, ui: CardUi): HTMLElement {
  const saved = commentAnswerOf(ui, ui.step);
  const savedAtts = saved ? (ui.answerAttachments?.[ui.step] ?? []) : [];
  const attCount = saved ? (saved.attachmentIds?.length ?? savedAtts.length) : 0;
  const selected = !!selectedCommentPick(card, ui);
  const li = el("li", "opt-item opt-item-comment");
  const btn = el("button", `opt opt-comment${saved ? " is-answered" : ""}${selected ? " is-selected" : ""}`);
  btn.type = "button";
  btn.dataset.tap = "";
  btn.dataset.act = "answer-comment";
  btn.dataset.q = String(ui.step);
  btn.setAttribute("role", "option");
  btn.setAttribute("aria-selected", String(selected));
  btn.setAttribute("data-testid", "opt-comment");
  btn.dataset.answered = String(!!saved);
  const step = ui.step + 1;
  const previewText = saved
    ? saved.comment.trim()
      ? commentPreview(saved.comment, 120) + (attCount > 0 ? ` (${t("card.answerCommentAttachCount", { n: attCount })})` : "")
      : attachOnlyLabel(attCount)
    : "";
  btn.setAttribute("aria-label", saved ? t("card.answerCommentEditAria", { step, text: previewText }) : t("card.answerCommentAria", { step }));
  const head = el("div", "opt-head");
  const left = el("div", "opt-head-l");
  left.append(commentIcon(), el("span", "opt-label oc-label", t("card.answerComment")));
  const hasText = Boolean(saved?.comment.trim());
  const right = el("div", "opt-head-r");
  if (saved) {
    if (!hasText && attCount > 0) {
      const attBadge = el("span", "oc-badge oc-att-badge", t("card.answerCommentAttachDoneCount", { n: attCount }));
      attBadge.setAttribute("data-testid", "opt-comment-attach-badge");
      right.append(attBadge, el("span", "oc-edit", t("card.answerCommentEdit")));
    } else {
      if (attCount > 0) {
        const attBadge = el("span", "oc-badge oc-att-badge", t("card.answerCommentAttachCount", { n: attCount }));
        attBadge.setAttribute("data-testid", "opt-comment-attach-badge");
        right.appendChild(attBadge);
      }
      const badge = el("span", "oc-badge", t("card.answerCommentDone"));
      badge.setAttribute("data-testid", "opt-comment-badge");
      right.append(badge, el("span", "oc-edit", t("card.answerCommentEdit")));
    }
  }
  head.append(left, right);
  btn.appendChild(head);
  if (saved) {
    if (hasText) {
      const pv = el("p", "oc-preview", commentPreview(saved.comment));
      pv.setAttribute("data-testid", "opt-comment-preview");
      btn.appendChild(pv);
    } else if (savedAtts.length === 0 && attCount > 0) {
      const pv = el("p", "oc-preview", attachOnlyLabel(attCount));
      pv.setAttribute("data-testid", "opt-comment-preview");
      btn.appendChild(pv);
    }
    const attStrip = renderCommentAttachmentStrip(savedAtts, attCount, "oc-att-strip", "opt-comment-attachments");
    if (attStrip) btn.appendChild(attStrip);
  } else {
    btn.appendChild(el("p", "opt-compact oc-hint", t("card.answerCommentHint")));
  }
  li.appendChild(btn);
  return li;
}

export function showFullExplanation(card:Card,ui:CardUi):boolean {
  return ui.showFullExplanation ?? !!(card.erabo?.showFull && (typeof matchMedia==="undefined" || !matchMedia("(max-height:670px), (max-height:785px) and (max-width:600px)").matches));
}

function explanationMode(card:Card,ui:CardUi):HTMLElement {
  const group=el("div","erabo-mode");
  group.setAttribute("role","group");
  group.setAttribute("aria-label",t("erabo.mode"));
  const full=showFullExplanation(card,ui);
  for(const [value,key] of [["summary","erabo.summary"],["full","erabo.full"]] as const) {
    const b=tapButton("explanation","erabo-tab",t(key),t(key),"erabo-"+value);
    b.dataset.mode=value;
    b.setAttribute("aria-pressed",String(full===(value==="full")));
    group.append(b);
  }
  return group;
}

function layerOne(card: Card, compact: boolean, ui: CardUi): HTMLElement {
  const L = card.layers;
  const sec = el("section", "l1");
  sec.setAttribute("data-testid", "layer1");
  const seqRaw = !L.plain && isSequence(card);
  if (!seqRaw) {
    const h = el("h2", "l1-decide");
    h.setAttribute("data-testid", "card-decide");
    appendRichText(h, L.decide || card.question || card.title);
    sec.appendChild(h);
  }
  const timeout = timeoutLine(card);
  if (timeout) sec.appendChild(timeout);
  if (compact) return sec;
  const row = (cls: string, k: string, v: string | undefined, id: string) => {
    if (!v) return;
    const p = el("p", `l1-row ${cls}`);
    p.setAttribute("data-testid", id);
    const val = el("span", "l1-v");
    appendRichText(val, v);
    p.append(el("span", "l1-k", k), val);
    sec.appendChild(p);
  };
  row("stopped", t("card.stopped"), L.stopped, "card-stopped");
  row("reassure", t("card.reassurance"), L.reassurance, "card-reassurance");
  // Inline a short owner-only glossary. A mixed glossary is opt-in so that
  // an unrelated note arriving over SSE cannot silently turn a swipe into scroll.
  const termsOpen = ui.termsOpen ?? (L.terms.length <= 4 && L.terms.every((term) => term.source === "lexicon"));
  const links = cardLinksStrip(card);
  if (links || L.terms.length) {
    const bar = el("div", "context-bar");
    if (L.terms.length) {
      const toggle = tapButton("terms", "terms-toggle", "", t("card.terms"), "terms-toggle");
      toggle.setAttribute("aria-expanded", String(termsOpen));
      toggle.setAttribute("aria-controls", "activeTerms");
      toggle.append(icon("down"), el("span", "", t("card.terms")), el("span", "term-count", String(L.terms.length)));
      bar.appendChild(toggle);
    }
    if (links) bar.appendChild(links);
    sec.appendChild(bar);
  }
  if (L.terms.length) {
    const dl = el("dl", "l1-terms");
    dl.setAttribute("data-testid", "card-terms");
    dl.id = "activeTerms";
    dl.hidden = !termsOpen;
    dl.setAttribute("aria-label", t("card.terms"));
    L.terms.forEach((term, i) => {
      const d = el("div", `term${term.source === "lexicon" ? " lex" : ""}`);
      const dd = el("dd");
      appendRichText(dd, term.note);
      if (term.source === "lexicon") {
        d.setAttribute("data-testid", `lex-term-${i}`);
        const b = tapButton("term-known", "term-known", t("card.termKnown"), t("card.termKnownAria", { word: term.word }), `term-known-${i}`);
        b.dataset.word = term.word;
        dd.prepend(el("span", "lex-badge", t("card.lexicon")));
        d.append(el("dt", "", term.word), dd, b);
      } else {
        d.append(el("dt", "", term.word), dd);
      }
      dl.appendChild(d);
    });
    sec.appendChild(dl);
  }
  return sec;
}

function sequenceBar(card: Card, ui: CardUi): HTMLElement {
  const n = card.questions.length;
  const wrap = el("section", "seq");
  wrap.setAttribute("data-testid", "seq");
  const bar = el("div", "seq-bar");
  const step = el("span", "seq-step", t("card.questionStep", { step: ui.step + 1, n }));
  step.setAttribute("data-testid", "seq-step");
  const dots = el("span", "seq-dots");
  dots.setAttribute("aria-hidden", "true");
  for (let i = 0; i < n; i++) {
    const answered = !!ui.picks[i];
    dots.appendChild(el("i", `${i === ui.step ? "now" : answered ? "done" : ""}${isCommentPick(ui.picks[i]) ? " via-comment" : ""}${isMultiPick(ui.picks[i]) ? " via-multi" : ""}`.trim()));
  }
  bar.append(step, dots);
  if (ui.step > 0) bar.appendChild(tapButton("back", "seq-back", t("card.previousQuestion"), t("card.previousQuestionAria")));
  wrap.appendChild(bar);
  for (let i = 0; i < ui.step; i++) {
    const pick = ui.picks[i];
    if (isCommentPick(pick)) {
      // Answered in the owner's own words (and/or attachments): a compact badge + one-line preview.
      const attCount = pick.attachmentIds?.length ?? ui.answerAttachments?.[i]?.length ?? 0;
      const hasText = Boolean(pick.comment.trim());
      const done = el("p", "seq-done is-comment");
      done.setAttribute("data-testid", `seq-done-${i}`);
      done.dataset.via = "comment";
      if (!hasText && attCount > 0) {
        done.append(
          el("span", "sd-num", `${i + 1}.`),
          el("span", "sd-badge sd-att", t("card.answerCommentAttachDone")),
          el("span", "sd-text", attachOnlyLabel(attCount)),
        );
      } else {
        done.append(el("span", "sd-num", `${i + 1}.`), el("span", "sd-badge", t("card.seqDoneComment")));
        if (attCount > 0) done.appendChild(el("span", "sd-badge sd-att", t("card.answerCommentAttachCount", { n: attCount })));
        done.appendChild(el("span", "sd-text", commentPreview(pick.comment, 60)));
      }
      wrap.appendChild(done);
      continue;
    }
    if (isMultiPick(pick)) {
      const labels = (multiSetOf(card, pick) ?? []).map((c) => c.label);
      const done = el("p", "seq-done is-multi", `${i + 1}. ${t("card.seqDoneMulti", { n: labels.length, labels: commentPreview(labels.join(", "), 60) })}`);
      done.setAttribute("data-testid", `seq-done-${i}`);
      done.dataset.via = "multi";
      wrap.appendChild(done);
      continue;
    }
    const c = pick ? choiceForPick(card, pick) : null;
    const done = el("p", "seq-done", `${i + 1}. ${c?.label ?? "—"}`);
    done.setAttribute("data-testid", `seq-done-${i}`);
    wrap.appendChild(done);
  }
  const q = el("p", "seq-prompt");
  appendRichText(q, card.questions[ui.step]?.prompt ?? "");
  q.setAttribute("data-testid", "seq-prompt");
  wrap.appendChild(q);
  return wrap;
}

export interface CardPosition {
  index: number;
  total: number;
}

function chevronSvg(dir: "prev" | "next"): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const poly = document.createElementNS(ns, "polyline");
  poly.setAttribute("points", dir === "prev" ? "15 18 9 12 15 6" : "9 18 15 12 9 6");
  svg.appendChild(poly);
  return svg;
}

/** In-card confirm pill bar: the only confirm trigger (CTA colors, Signal Red dot + hold sweep when irreversible). */
function inCardConfirmBar(card: Card, ui: CardUi): HTMLButtonElement {
  const mode = confirmModeFor(card, ui);
  const hard = mode === "direct-hold";
  const showDot = mode === "direct-hold" || mode === "review-hold";
  const multi = multiActive(card, ui, ui.step) && !selectedCommentPick(card, ui);
  const n = multi ? checkedOf(card, ui, ui.step).length : 0;
  const rec = multi ? multiRowsOf(card, ui.step).find((c) => multiShowsRecommended(card, ui.step, c))?.label : undefined;
  const empty = card.erabo?.requireExplicit && !selectedOptionFor(card,ui);
  const recordPreview = !empty && mode === "tap" && !hard ? recordOnlyConfirmPreview(card, ui) : null;
  const action = !empty && (mode === "tap" || hard) && previewAllowed(card, ui)
    ? selectedOptionFor(card, ui)?.choice.action : undefined;
  const copy = action ? actionCopy(action.id) : undefined;
  const label = copy ? (hard ? copy.hold ?? t("card.confirmHold") : copy.confirm) : empty ? t("erabo.pick") :
    mode === "multi-empty"
      ? rec && Array.from(rec).length <= 10
        ? t("card.confirmMultiEmptyRec", { label: rec })
        : t("card.confirmMultiEmpty")
      : multi && mode === "next"
        ? t("card.confirmMultiNext", { n })
        : recordPreview === "done"
          ? t("card.confirmRecordDone")
          : recordPreview === "only"
            ? t("card.confirmRecordOnly")
            : multi && mode === "tap"
              ? t("card.confirmMulti", { n })
              : mode === "next"
                ? t("card.confirmNext")
                : mode === "review-hold"
                  ? t("card.confirmReview")
                  : hard
                    ? t("card.confirmHold")
                    : t("card.confirmChoice");
  const hintText = mode === "multi-empty" ? "SELECT" : mode === "next" ? "NEXT" : mode === "review-hold" ? "REVIEW" : hard ? "0.65s" : "TAP";

  const btn = el("button", "card-confirm-bar");
  btn.type = "button";
  btn.dataset.holdConfirm = "card";
  btn.dataset.irreversible = String(hard);
  btn.dataset.confirmMode = mode;
  if (empty) btn.disabled = true;
  btn.setAttribute("data-testid", "card-confirm-btn");
  btn.setAttribute("aria-label", hard && !copy?.hold ? t("card.holdAria") : label);
  // 0 checked: still focusable and announced (never `disabled`); a press only explains what to do.
  if (mode === "multi-empty") btn.setAttribute("aria-disabled", "true");

  const sweep = el("span", "hold-sweep");
  sweep.setAttribute("aria-hidden", "true");

  const left = el("span", "cc-left");
  if (showDot) {
    const dot = el("span", "cc-dot");
    dot.setAttribute("aria-hidden", "true");
    left.append(dot, icon("lock"));
  }
  left.appendChild(el("span", "cc-label", label));

  const hint = el("span", "cc-hint", hintText);
  btn.append(sweep, left, hint);
  return btn;
}

/** In-card bottom action row: compact [‹ 1 / N ›] switcher pill + wide confirm pill. */
function inCardBottomRow(card: Card, ui: CardUi, pos: CardPosition): HTMLElement {
  const row = el("div", "card-bottom-row");
  row.setAttribute("data-testid", "card-bottom-row");

  const sw = el("div", "card-in-switcher");
  sw.setAttribute("data-testid", "card-in-switcher");
  sw.setAttribute("role", "group");
  sw.setAttribute("aria-label", t("card.switcherAria"));

  const single = pos.total <= 1;
  if (single && card.erabo?.questionId === "owner-decision") {
    sw.hidden = true;
    row.classList.add("desk-single");
  }
  const prev = el("button", "in-sw-btn");
  prev.type = "button";
  prev.dataset.tap = "";
  prev.dataset.act = "prev-card";
  prev.setAttribute("data-testid", "card-in-prev-btn");
  prev.setAttribute("aria-label", t("card.previousCard"));
  prev.disabled = single;
  prev.appendChild(chevronSvg("prev"));

  const counter = el("span", "in-sw-pos", `${pos.index} / ${pos.total}`);
  counter.setAttribute("data-testid", "card-in-pos");

  const next = el("button", "in-sw-btn");
  next.type = "button";
  next.dataset.tap = "";
  next.dataset.act = "next-card";
  next.setAttribute("data-testid", "card-in-next-btn");
  next.setAttribute("aria-label", t("card.nextCard"));
  next.disabled = single;
  next.appendChild(chevronSvg("next"));

  sw.append(prev, counter);
  if (document.documentElement?.getAttribute?.("data-design") === "sky" && pos.total > 1 && pos.total <= 12) {
    const dots = el("span", "page-dots");
    dots.setAttribute("aria-hidden", "true");
    for (let i = 1; i <= pos.total; i++) dots.appendChild(el("i", i === pos.index ? "now" : ""));
    sw.appendChild(dots);
  }
  sw.appendChild(next);
  row.append(sw, inCardConfirmBar(card, ui));
  return row;
}

function clockIcon(): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const circle = document.createElementNS(NS, "circle");
  circle.setAttribute("cx", "12");
  circle.setAttribute("cy", "12");
  circle.setAttribute("r", "9");
  const hand = document.createElementNS(NS, "polyline");
  hand.setAttribute("points", "12 7 12 12 15.5 14");
  svg.append(circle, hand);
  return svg;
}

/** Keep tab order the same as the drawn row: on phones 複数選択 is first and 原文 last;
 *  desktops keep 原文 in the header and the switch after its count. */
function orderMultiToggle(tools: HTMLElement, phone: boolean): void {
  const multi = tools.querySelector<HTMLElement>(".opts-multi-pill");
  if (!multi) return;
  if (phone) {
    if (tools.firstElementChild !== multi) tools.prepend(multi);
  } else if (tools.children[tools.children.length - 1] !== multi) tools.append(multi);
}

export const LANDSCAPE_QUERY = "(min-width: 540px) and (max-width: 899px) and (max-height: 540px) and (orientation: landscape)";

/** Renders the current question on the live decision surface. */
export function renderCardContent(
  root: HTMLElement,
  card: Card,
  ui: CardUi,
  pos: CardPosition = { index: 1, total: 1 },
): void {
  const media = card.media[0];
  const compact = card.media.length > 0;
  root.classList.toggle("text", !compact);
  root.classList.toggle("risk-hard", card.risk.irreversible);
  root.classList.toggle("risk-soft", !card.risk.irreversible && card.risk.suspected);
  root.dataset.kind = card.kind;
  // Keep the source reachable above long or media-heavy prompts.
  const head = el("header", "card-head");
  if (card.links?.some(link => link.kind === "creative-review")) head.classList.add("review-head");
  const idm = /^([A-Z][A-Z0-9]*-\d+)[:：]?\s+(.+)$/.exec(card.title);
  const title = el("span", "card-title", idm ? idm[2] : card.title);
  title.setAttribute("data-testid", "card-title");
  title.title = card.title;

  const displayBotName = resolveAgentDisplayName(card.botName);
  const who = el("div", "card-who");
  const name = el("span", "bot-chip");
  name.append(el("span", "agent-name", displayBotName), icon("message"));
  const meta = el("div", "who-meta");
  meta.append(el("span", "item-no", `#${card.itemNumber}`));
  if (idm) meta.append(el("span", "card-id", idm[1]));
  meta.append(el("span", "meta-sep", "·"), title);
  if (card.chatTitle) {
    // Side-chat source: one-line pill beside the bot name (Home cards keep the plain name row).
    const top = el("div", "who-top");
    const dedicated = card.erabo?.questionId === "owner-decision" && (card.chatTitle === "SwipeDuck 専用" || card.chatTitle === "SwipeDeck 専用");
    const pill = el("span", "chat-pill", dedicated ? t("receipt.dedicated") : card.chatTitle);
    pill.setAttribute("data-testid", "card-chat-pill");
    pill.title = t("card.session", { title: card.chatTitle });
    top.append(name, pill);
    who.append(top, meta);
  } else {
    who.append(name, meta);
  }

  const face = avatarImg(card.botName, "bot-av-card");
  face.setAttribute("data-testid", "card-bot-avatar");

  const actions = el("div", "head-actions");
  const snoozeBtn = tapButton("snooze", "pill-act pill-snooze", "", t("card.snoozeAria"), "card-snooze-btn");
  snoozeBtn.title = t("card.snooze30m");
  snoozeBtn.appendChild(clockIcon());
  // The clock carries its name on every card, so it reads as an action (not a second timer beside a
  // deadline line) and looks the same on every card of the deck.
  snoozeBtn.classList.add("has-label");
  snoozeBtn.appendChild(el("span", "snooze-label", t("card.snoozeShort")));
  const original = tapButton("original", "pill-act", t("card.original"), t("card.originalAria"), "card-original-btn");
  original.prepend(icon("sourceSheet"));
  actions.append(snoozeBtn, original);

  const metaWrap = el("div", "card-meta-wrap");
  metaWrap.appendChild(who);
  // A card with onTimeout keeps its countdown on the "if no reply" line under the decision instead.
  if (typeof card.expiresAt === "number" && Number.isFinite(card.expiresAt) && !card.onTimeout) {
    const countdown = el("span", "card-countdown");
    countdown.setAttribute("data-testid", "card-countdown");
    countdown.setAttribute("role", "timer");
    updateCountdownBadge(countdown, card.expiresAt);
    metaWrap.appendChild(countdown);
  }
  const contact = tapButton("agent-chat","agent-contact","",t("chat.open",{agent:displayBotName}),"card-agent-chat");
  contact.setAttribute("aria-haspopup","dialog");
  contact.setAttribute("aria-controls","agentDialog");
  contact.dataset.owner = card.botName;
  contact.dataset.cardId = card.id;
  contact.dataset.eventId = card.eventId ?? "";
  contact.title = t("chat.open",{agent:card.botName});
  if (card.source === "sandbox" && face.dataset.kind === "fallback") {
    face.classList.add("sample-avatar");
    const mark = el("span", "agent-symbol");
    mark.setAttribute("aria-hidden", "true");
    mark.appendChild(sourceIcon(card.botName));
    contact.appendChild(mark);
  }
  contact.append(face, metaWrap);
  head.append(contact, actions);
  root.appendChild(head);

  // Middle scrollable container (overflow stays hidden on normal screens; enables vertical scroll ONLY on constrained screens like 320×568)
  const scroll = el("div", "card-scroll");
  scroll.setAttribute("data-testid", "card-scroll");

  let risk: HTMLElement | undefined;
  if (card.risk.irreversible) {
    const r = el("div", "risk-band");
    r.setAttribute("data-testid", "risk-banner");
    r.setAttribute("role", "note");
    const left = el("span", "risk-left");
    const dot = el("span", "signal-dot");
    dot.setAttribute("aria-hidden", "true");
    left.append(dot, icon("lock"), el("span", "", t("card.irreversibleOptions")));
    r.append(left, el("span", "risk-hint", t("card.riskHint")));
    risk = r;
  } else if (card.risk.suspected) {
    const r = el("div", "risk-note", t("card.riskSuspected"));
    r.setAttribute("data-testid", "risk-note");
    risk = r;
  }

  const mediaBlock = renderCardMedia(card);
  if (mediaBlock) {
    if (card.media.length === 1 && media && media.kind !== "audio" && media.aspect < 1) root.classList.add("has-portrait");
    scroll.appendChild(mediaBlock);
  }

  const lite = document.documentElement?.dataset?.lite === "true";
  const overview = layerOne(card, false, ui);
  scroll.appendChild(overview);
  (card.layers.codeBlocks ?? []).forEach((block, idx) => {
    const isOpen = ui.codeOpen?.[idx] ?? idx === 0;
    scroll.appendChild(renderCodeBlock(block, idx, isOpen));
  });
  if (isSequence(card)) scroll.appendChild(sequenceBar(card, ui));
  const comparison = comparisonBlock(card, ui.step);
  if (comparison) scroll.appendChild(comparison);
  // One vertical scroller and one set of live controls in both orientations.
  // Keeping the question before the attachments prevents a strip of media
  // from taking the entire first screen in a short, landscape viewport.
  const widePhone = typeof matchMedia === "function" && matchMedia(LANDSCAPE_QUERY).matches;
  const briefing = widePhone ? [...scroll.children] : null;
  const optsHead = optionsHead(card, ui);
  // Preserve the one real Source control and its selection/focus handling.
  // The phone uses the row before the choices. Desktops keep the header trigger.
  const tools = optsHead ?? el("div", "opts-head");
  tools.classList.add("decision-tools");
  if (card.gateNotice?.length) {
    // Let through by the question gate: one quiet line, below any irreversible warning.
    const what = card.gateNotice.map((rule) => t(`card.gateNotice.${rule}`)).join(getLocale() === "ja" ? "／" : " / ");
    const note = el("p", "gate-note", t("card.gateNotice", { what }));
    note.setAttribute("data-testid", "gate-note");
    note.setAttribute("role", "note");
    overview.prepend(note);
  }
  if (risk) overview.prepend(risk);
  if (typeof matchMedia === "function" && matchMedia("(max-width: 899px)").matches) {
    orderMultiToggle(tools, true);
    tools.append(original);
  }
  scroll.appendChild(tools);
  if (card.erabo?.options.some(item=>item.summary!==item.source)) scroll.append(explanationMode(card,ui));
  const choices = optionList(card, ui, compact, lite);
  if (card.erabo) choices.classList.add("erabo-choices");
  if (card.erabo?.questionId === "owner-decision") choices.classList.add("desk-choices");
  scroll.appendChild(choices);

  // Fold only supporting copy. The risk band, deadline, locks, reasons and
  // confirm control stay outside this list, including during a card handoff.
  if (lite) {
    // An explicit-choice brief can use reassurance for its risk note.
    const context = card.erabo?.requireExplicit ? ".l1-row.stopped" : ".l1-row";
    const details = scroll.querySelectorAll(context + ", .card-links, .cmp, .opt-details, .erabo-copy, .erabo-mode");
    if (details.length) {
      const expanded = !!ui.liteExpanded;
      const label = t(expanded ? "card.hideDetails" : "card.showDetails");
      const toggle = tapButton("lite-details", "lite-details", label, label, "lite-details");
      toggle.setAttribute("aria-expanded", String(expanded));
      toggle.appendChild(icon("down"));
      const first = overview.querySelector(context + ", .context-bar, .l1-terms");
      overview.insertBefore(toggle, first);
      if (!expanded) {
        for (const detail of details) detail.remove();
        overview.querySelector(".context-bar:empty")?.remove();
      }
    }
  }
  // Compact review mode keeps the consequence of a selection next to the
  // confirm key. No answer is generated when evidence is opened or closed.
  if (document.documentElement?.hasAttribute?.("data-design") && !compact && !isSequence(card) && !multiActive(card, ui, ui.step)) {
    root.classList.add("focused");
    const details = choices.querySelector<HTMLElement>(".is-selected .opt-details");
    const source = overview.querySelector<HTMLElement>(".context-bar");
    const extra = el("div", "evidence-tools");
    extra.id = "askEvidence";
    const kinds: string[] = [];
    if (card.layers.terms.length) kinds.push(t("card.terms") + " " + card.layers.terms.length);
    const small = !lite && typeof matchMedia === "function" && matchMedia("(max-height: 650px) and (max-width: 899px)").matches;
    if (small && overview.querySelector(".l1-row")) kinds.push(t("detail.context"));
    const name = kinds.join(getLocale() === "ja" ? "・" : " · ") || t("detail.context");
    const disclosure = tapButton("evidence", "evidence-toggle", name, name, "evidence-toggle");
    disclosure.appendChild(icon("down"));
    disclosure.setAttribute("aria-expanded", String(!!ui.evidenceOpen));
    disclosure.setAttribute("aria-controls", extra.id);
    extra.hidden = !ui.evidenceOpen;
    if (source) {
      // Each reference remains reachable from the card. A tap on the terms
      // control opens the definitions themselves, never another disclosure.
      const links = source.querySelector(".card-links");
      if (links) overview.appendChild(links);
      const terms = overview.querySelector<HTMLElement>(".l1-terms");
      if (terms) {
        terms.hidden = false;
        extra.appendChild(terms);
      }
      source.remove();
    }
    // Switching selection mode is an action, never supporting evidence.
    // Keep it next to the options in both single and multiple modes.
    if (small) {
      // Keep the whole question, choices and irreversible consequence together.
      // Relocate supporting text so there is one accessible copy in Details.
      extra.prepend(...overview.querySelectorAll<HTMLElement>(".l1-row"));
    }
    if (extra.childElementCount) {
      if (tools.childElementCount) {
        const multi = tools.querySelector(".opts-multi-pill");
        if (original.parentElement === tools) tools.insertBefore(disclosure, original);
        else if (multi) tools.insertBefore(disclosure, multi);
        else tools.appendChild(disclosure);
        overview.appendChild(extra);
      } else overview.append(disclosure, extra);
    }
    if (details) {
      // The other lines of the selected option (the lock and its reason stay inside the option itself).
      details.classList.add("consequence");
      // Right under the option it belongs to (inside its list item), never as a note on the next option.
      const item = choices.querySelector<HTMLElement>(".opt.is-selected")?.parentElement;
      if (item?.classList.contains("opt-item")) item.appendChild(details);
      else scroll.appendChild(details);
    }
  } else root.classList.remove("focused");

  if (ui.note) {
    const n = el("p", "note-chip");
    n.setAttribute("data-testid", "card-note");
    n.append(el("strong", "", t("card.note")), document.createTextNode(" "));
    appendRichText(n, ui.note);
    scroll.appendChild(n);
  }

  if (briefing) {
    const question = el("div", "split-question");
    const response = el("div", "split-response");
    // Lite may have removed supporting content since we collected the briefing.
    question.append(...briefing.filter(node => node.parentElement === scroll));
    if (mediaBlock?.parentElement === question) question.append(mediaBlock);
    response.append(...scroll.children);
    scroll.append(question, response);
  }
  root.appendChild(scroll);

  // In-card bottom action row (switcher + confirm pill), pinned outside the scroll area.
  const bottom = inCardBottomRow(card, ui, pos);
  root.appendChild(bottom);
}

/** Layer 3: the bot's original text, every option in full, and the links. */
export interface SourceSelection {
  ui: (card: Card) => CardUi;
  choose: (source: Card, step: number, row: number, many: boolean) => boolean;
}

export function sourceState(card: Card, ui: CardUi): string {
  return JSON.stringify([ui.step, multiActive(card, ui, ui.step), ui.selected[ui.step], ui.checked?.[ui.step], ui.picks]);
}

/**
 * Secondary detail shown inside `ul.or-opts` in the 原文 sheet.
 * When the step already renders a comparison table directly above `ul.or-opts`, keep only
 * the fields that do not appear in the table (independent effect, Bot step, owner step, reversibility)
 * so the selectable rows stay scannable without repeating the four table cells verbatim.
 */
function originalOptionDetail(c: ChoiceOption, tabled: boolean): string | null {
  if (!tabled) return c.detail || null;
  const p = c.plain;
  if (!p) return c.detail || null;
  const parts: string[] = [];
  if (p.change && p.effect) parts.push(`${t("card.effect")}: ${p.effect}`);
  if (p.botDoes) parts.push(`Bot: ${p.botDoes}`);
  if (p.youDo) parts.push(`${t("card.you")}: ${p.youDo}`);
  const rev = reversibleText(p);
  if (rev) {
    if (p.reversible === "no" && p.why) {
      parts.push(getLocale() === "ja" ? `${rev}（${p.why}）` : `${rev} (${p.why})`);
    } else {
      parts.push(rev);
    }
  }
  return parts.length ? parts.join(" · ") : null;
}

/** Source views are wired only to choice edits. They never arm or submit an answer. */
export function renderOriginal(body: HTMLElement, card: Card, controls?: SourceSelection): void {
  disconnectHorizontalEdgeFades(body);
  body.replaceChildren();
  if (card.layers.plain) body.appendChild(el("div", "or-summary-label", t("original.summary")));
  const h = el("h3", "or-decide");
  renderMarkdownInline(h, card.layers.decide || card.question);
  setHeading(h);
  body.appendChild(h);
  const askId = extractInboxAskId(card.id);
  if (askId) {
    const bar = el("div", "or-askid-bar");
    bar.setAttribute("data-testid", "orig-askid-bar");
    bar.appendChild(createAskIdCopyButton(askId, { testid: "orig-askid-copy", style: "detail" }));
    body.appendChild(bar);
  }
  const sec = (title: string) => {
    const s = el("section", "or-sec");
    s.appendChild(el("h4", "", title));
    body.appendChild(s);
    return s;
  };
  const orig = card.layers.original || card.body || card.gist;
  const s1 = sec(t("original.botText"));
  const pre = el("div", "or-text orig-md");
  renderMarkdownBlock(pre, orig || t("original.none"));
  pre.setAttribute("data-testid", "orig-text");
  s1.appendChild(pre);

  const qs = card.questions.length ? card.questions : [{ index: 0, prompt: card.question, choices: card.choices, more: [] }];
  const s2 = sec(t("original.options"));
  qs.forEach((q, qi) => {
    // Avoid making the owner read a verbatim copy of the headline twice.
    if (qs.length > 1 || (q.prompt && q.prompt.trim() !== (card.layers.decide || card.question).trim())) {
      const qp = el("p", "or-q", qs.length > 1 ? `${t("card.questionStep", { step: qi + 1, n: qs.length })}: ` : "");
      renderMarkdownInline(qp, q.prompt);
      s2.appendChild(qp);
    }
    const compareItems = compareItemsOf(card, qi);
    if (compareItems) s2.appendChild(compareTable(card, qi, compareItems));
    const ul = el("ul", compareItems ? "or-opts has-compare" : "or-opts");
    const ui = controls?.ui(card);
    const active = !!ui && qi === ui.step;
    const many = !!ui && multiActive(card, ui, qi);
    const rows: Array<{ mark: string; choice: ChoiceOption }> = many
      ? multiRowsOf(card, qi).map((choice) => ({ mark: "", choice }))
      : listStepOptions(card, qi).map((it) => ({ mark: it.arrow, choice: it.choice }));
    const selected = active && !many ? selectedOptionFor(card, ui)?.choice : undefined;
    const checked = ui && many ? checkedOf(card, ui, qi) : [];
    ul.dataset.question = String(qi);
    if (active) ul.dataset.mode = many ? "multi" : "single";
    rows.forEach(({ mark, choice: c }, index) => {
      const li = el("li");
      const text = el("div", "or-copy");
      const b = el("b", "opt-label", mark ? `${mark} ` : "");
      const recommended = many ? multiShowsRecommended(card, qi, c) : c.recommended;
      renderMarkdownInline(b, c.label + (recommended ? " (" + t("card.recommended") + ")" : ""));
      text.append(b);
      const detail = originalOptionDetail(c, !!compareItems);
      if (detail) {
        const d = el("span");
        renderMarkdownInline(d, detail);
        text.appendChild(d);
      }
      li.appendChild(text);
      if (controls && active) {
        const marker = el("button", "or-pick");
        marker.type = "button";
        marker.dataset.sourceChoice = String(index);
        marker.setAttribute("data-testid", `orig-choice-${index}`);
        marker.setAttribute("aria-label", c.label + (needsHold(c) ? " · " + t("common.reversible.no") : ""));
        if (many) marker.setAttribute("role", "checkbox");
        marker.appendChild(icon("check"));
        const mark = (on: boolean) => {
          marker.setAttribute(many ? "aria-checked" : "aria-pressed", String(on));
          li.classList.toggle("is-picked", on);
        };
        mark(many ? checked.includes(c.replyIndex!) : c === selected);
        li.appendChild(marker);
        li.addEventListener("click", (event) => {
          const target = event.target as Element;
          if (target.closest("a[href]") || !li.isConnected) return;
          if (!target.closest("button") && window.getSelection()?.type === "Range") return;
          if (!controls.choose(card, qi, index, many)) return;
          if (many) mark(checkedOf(card, ui, qi).includes(c.replyIndex!));
        });
      }
      ul.appendChild(li);
    });
    s2.appendChild(ul);
    const savedComment = ui ? commentAnswerOf(ui, qi) : null;
    if (savedComment) {
      const savedAtts = ui?.answerAttachments?.[qi] ?? [];
      const attCount = savedComment.attachmentIds?.length ?? savedAtts.length;
      const hasText = Boolean(savedComment.comment.trim());
      const box = el("div", "or-comment-answer");
      box.setAttribute("data-testid", `orig-comment-answer-${qi}`);
      const head = el("div", "or-ca-head");
      if (!hasText && attCount > 0) {
        head.appendChild(el("span", "or-ca-badge", t("card.answerCommentAttachDoneCount", { n: attCount })));
      } else {
        head.appendChild(el("span", "or-ca-badge", t("card.answerCommentDone")));
        if (attCount > 0) head.appendChild(el("span", "or-ca-badge", t("card.answerCommentAttachCount", { n: attCount })));
      }
      box.appendChild(head);
      if (hasText) {
        box.appendChild(el("p", "or-ca-text", savedComment.comment.trim()));
      } else if (savedAtts.length === 0 && attCount > 0) {
        box.appendChild(el("p", "or-ca-text", attachOnlyLabel(attCount)));
      }
      const strip = renderCommentAttachmentStrip(savedAtts, attCount, "oc-att-strip or-ca-atts", `orig-comment-attachments-${qi}`);
      if (strip) box.appendChild(strip);
      s2.appendChild(box);
    }
  });

  if (card.layers.terms.length) {
    const s3 = sec(t("original.term"));
    const dl = el("dl", "or-terms");
    for (const t of card.layers.terms) {
      const dd = el("dd");
      renderMarkdownInline(dd, t.note);
      dl.append(el("dt", "", t.word), dd);
    }
    s3.appendChild(dl);
  }
  if (card.doneMeans) {
    const done = el("div", "or-text orig-md");
    done.setAttribute("data-testid", "orig-done-means");
    renderMarkdownBlock(done, card.doneMeans);
    sec(t("original.doneMeans")).appendChild(done);
  }

  // The list holds only links the sheet does not already show: a link in the text above (the bot's
  // text, an option, the done line) is not repeated. Orca's "dispatch" notes (the agents' own
  // bookkeeping, with no address) are left out; other records without an address stay, as text.
  const extractedUrls = extractCardUrls(card);
  const seenHrefs = new Set<string>();
  for (const a of Array.from(body.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    const shown = sanitizeHttpUrl(a.getAttribute("href"));
    if (shown) seenHrefs.add(shown);
  }
  const linkItems: HTMLLIElement[] = [];
  for (const u of extractedUrls) {
    if (seenHrefs.has(u.href)) continue;
    seenHrefs.add(u.href);
    const li = el("li");
    const a = el("a", "", u.label || u.href);
    a.href = u.href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    li.appendChild(a);
    linkItems.push(li);
  }
  for (const l of card.links) {
    const href = sanitizeHttpUrl(l.url);
    if (href) {
      if (seenHrefs.has(href)) continue;
      seenHrefs.add(href);
      const li = el("li");
      const a = el("a", "", l.title || href);
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      li.appendChild(a);
      linkItems.push(li);
    } else if (l.kind !== "dispatch") {
      // A file, commit or other reference without an address is still the owner's to read, as text.
      linkItems.push(el("li", "", `${l.kind}: ${l.title}`));
    }
  }
  if (linkItems.length) {
    const s4 = sec(t("original.links"));
    const ul = el("ul", "or-links");
    ul.setAttribute("data-testid", "orig-links");
    ul.append(...linkItems);
    s4.appendChild(ul);
  }
  typesetCard(body);
}

/**
 * Vertical swipes are choices on standard viewports, so the card steps down in density
 * (`dense`, `tight`, `terse`) cleanly first. When content still exceeds the pinned inner frame
 * (e.g. 320×568), enables vertical scroll exclusively on `.card-scroll` (`data-overflow="true"`)
 * while keeping `.card-head` and `.card-bottom-row` pinned. Owner glossary annotations
 * (`.l1-terms .term.lex`) are never hidden to make room: the scroll keeps them readable.
 */
export function fitCard(root: HTMLElement): number {
  const levels = ["dense", "tight", "terse"];
  root.classList.remove(...levels);
  root.dataset.overflow = "false";
  const sc = root.querySelector<HTMLElement>(".card-scroll");
  // A tall question can put the toolbar below the fold. Keep the same controls
  // reachable next to confirm, without cloning buttons or disconnecting events.
  const controls = root.querySelector<HTMLElement>(".decision-tools");
  const source = root.querySelector<HTMLElement>('[data-act="original"]');
  const bar = root.querySelector<HTMLElement>(".card-bottom-row");
  const phone = typeof matchMedia === "function" && matchMedia("(max-width: 899px)").matches;
  if (controls && source && sc && bar) {
    const options = sc.querySelector<HTMLElement>(".opts");
    if (phone && source.parentElement !== controls) controls.append(source);
    else if (!phone && source.parentElement === controls) root.querySelector(".head-actions")?.appendChild(source);
    orderMultiToggle(controls, phone);
    const group = sc.querySelector<HTMLElement>(".decision-pair");
    if (group && group.firstElementChild) {
      group.replaceWith(group.firstElementChild);
    }
    if (options && (group || controls.classList.contains("pinned-tools") || controls.parentElement !== options.parentElement)) {
      options.parentElement?.insertBefore(controls, options);
    }
    controls.classList.remove("pinned-tools");

    // Reuse the glossary control alongside Original and Multi on a four-way
    // phone card. Keep definitions below the toggle so opening a long list
    // doesn't push the close button past the bottom of the viewport.
    const overview = sc.querySelector<HTMLElement>(":scope > .l1");
    const terms = sc.querySelector<HTMLElement>(".context-bar > .terms-toggle:only-child")?.parentElement;
    if (overview && terms) {
      const definitions = sc.querySelector<HTMLElement>(".l1-terms");
      const shareRow = phone && matchMedia("(orientation: portrait)").matches
        && options?.matches(".direction-set:not([data-select=multi])") && options.childElementCount === 4;
      if (shareRow) {
        if (terms.parentElement !== controls) source.before(terms);
        if (definitions && controls.nextElementSibling !== definitions) controls.after(definitions);
      } else if (terms.parentElement === controls) {
        overview.appendChild(terms);
        if (definitions) overview.appendChild(definitions);
      }
    }
  }
  for (const lex of root.querySelectorAll<HTMLElement>(".l1-terms .term.lex")) lex.hidden = false;
  const over = () => root.scrollHeight > root.clientHeight + 1 || (!!sc && sc.scrollHeight > sc.clientHeight + 1);
  let level = 0;
  while (over() && level < levels.length) root.classList.add(levels[level++]!);
  if (over()) root.dataset.overflow = "true";
  for (const pre of root.querySelectorAll<HTMLElement>(".card-code-block .code-pre")) {
    pre.dataset.scrollY = pre.scrollHeight > pre.clientHeight + 2 ? "true" : "false";
  }
  const title = root.querySelector<HTMLElement>(".card-title");
  if (title) {
    title.hidden = false;
    if (title.clientWidth < 36) title.hidden = true;
  }
  root.dataset.density = String(level);
  return level;
}
