// Text-first card (layers 1-3) for the SWIPEDECK Smoked Slate shell (any color scheme).
// Builds DOM strictly with textContent: nothing from a bot is ever parsed as HTML.
// Interactive controls use <button data-tap data-act=…>; main.ts routes taps through the
// gesture tracker so a swipe starting on a card control still swipes cleanly.

import type { AnswerPick, Card, ChoiceMap, ChoiceOption, Direction, PlainOption } from "../shared/types";
import { choiceForPick, isCommentPick, isMultiPick, multiChoice, multiSetOf, needsHold, replyOptionsOf } from "../shared/answer";
import { extractCardUrls, parseLinkSegments, sanitizeHttpUrl } from "../shared/links";
import { avatarImg } from "./avatars";
import { createAskIdCopyButton, extractInboxAskId } from "./clipboard";
import { getLocale, t } from "./i18n";
import { renderCardMedia } from "./media-card";
import { classifyDiffLine, formatCountdown } from "./feature-utils";

/** Per-card UI state: sequence step, answers so far, selected option per step, and ひとこと. */
export interface CardUi {
  step: number;
  picks: Array<AnswerPick | undefined>;
  selected: Array<AnswerPick | undefined>;
  armedMore: number | null;
  note: string;
  /** Unsaved comment-drawer text, kept across close / backdrop tap until submit, memo save or 消す. */
  draftNote?: string;
  /** Unsaved quick-chip selection, same lifetime as draftNote. */
  draftChips?: string[];
  /** Per-block <details class="card-code-block"> open state (index 0 defaults open across re-renders). */
  codeOpen?: Record<number, boolean>;
  /** Multi-image view mode ("strip" side-by-side vs "compare" Before/After slider). */
  mediaView?: "strip" | "compare";
  /** Indices into comparable image attachments for Before/After comparison. */
  compareA?: number;
  compareB?: number;
  /** Current comparison slider split percentage (0..100). */
  comparePct?: number;
  /** Ask event id the step / picks / selections belong to (a newer ask on the same card resets them). */
  askEventId?: string;
  /**
   * Per-question 「コメントで答える」 drawer state, by step: `note` is the saved comment answer (if any),
   * draftNote / draftChips the unsaved words (same lifetime rules as the card's comment draft).
   */
  answerDrafts?: Array<AnswerDraft | undefined>;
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
 * Rows of a step in multi mode: the agent's reply options in agent order (replyIndex ascending).
 * Rendering, ↑/↓ focus, number keys and x / Space all use this order.
 */
export function multiRowsOf(card: Card, step: number): ChoiceOption[] {
  return replyOptionsOf(card, step);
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
      // The first checked option (agent order, lowest replyIndex) becomes the single selection.
      const firstIdx = checkedOf(card, ui, step)[0];
      const first = firstIdx === undefined ? undefined : listStepOptions(card, step).find((it) => it.choice.replyIndex === firstIdx);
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
  const chosen = found ?? items[0]!;
  ui.selected[ui.step] = chosen.pick;
  return chosen;
}

export type ConfirmMode = "next" | "review-hold" | "direct-hold" | "tap" | "multi-empty";

/** Determines how the primary confirm trigger behaves for the active card/step. */
export function confirmModeFor(card: Card, ui: CardUi): ConfirmMode {
  if (selectedCommentPick(card, ui)) {
    if (ui.step < card.questions.length - 1) return "next";
    const earlierHard = ui.picks.slice(0, ui.step).some((p) => !!p && needsHold(choiceForPick(card, p)));
    return earlierHard ? "review-hold" : "tap";
  }
  if (multiActive(card, ui, ui.step)) {
    const set = checkedChoices(card, ui, ui.step);
    if (!set.length) return "multi-empty";
    if (isSequence(card) && ui.step < card.questions.length - 1) return "next";
    const earlierHard = isSequence(card) && ui.picks.slice(0, ui.step).some((p) => !!p && needsHold(choiceForPick(card, p)));
    // A checked irreversible option is listed with the whole set on the 押さえて確定 sheet.
    return earlierHard || set.some(needsHold) ? "review-hold" : "tap";
  }
  const sel = selectedOptionFor(card, ui);
  if (!sel) return "tap";
  if (isSequence(card)) {
    if (ui.step < card.questions.length - 1) return "next";
    const earlierHard = ui.picks.slice(0, ui.step).some((p) => !!p && needsHold(choiceForPick(card, p)));
    if (earlierHard) return "review-hold";
  }
  return needsHold(sel.choice) ? "direct-hold" : "tap";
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
  return details;
}

export function updateCountdownBadge(badge: HTMLElement, expiresAt: number, now = Date.now()): void {
  const remaining = expiresAt - now;
  badge.textContent = formatCountdown(expiresAt, getLocale(), now);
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
    a.title = u.href;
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

/** Compact 1-line summary for unselected options so all 4 rows stay clean and scannable. */
function compactSummaryText(c: ChoiceOption): string {
  const p = c.plain;
  const parts: string[] = [];
  if (p?.effect) parts.push(p.effect);
  else if (p?.botDoes) parts.push(p.botDoes);
  else if (!p && c.detail) parts.push(c.detail);
  if (p?.youDo) parts.push(p.youDo);
  if (!parts.length && p?.why) parts.push(p.why);
  return parts.join(" · ");
}

/** Full structured lines for the selected option (strictly neutral monochrome ink — zero red body text). */
function plainLines(c: ChoiceOption): HTMLElement[] {
  const out: HTMLElement[] = [];
  const p = c.plain;
  const line = (k: string, v: string, cls = "") => {
    const row = el("p", `opt-line${cls}`);
    row.append(el("strong", "opt-k", k), document.createTextNode(v));
    out.push(row);
  };
  if (p?.effect) line(t("card.effect"), p.effect);
  else if (!p && c.detail) line(t("card.effect"), c.detail);
  if (p?.botDoes) line("Bot", p.botDoes);
  if (p?.youDo) line(t("card.you"), p.youDo, /何もしない|nothing/i.test(p.youDo) ? " none" : " you");
  if (p?.reversible === "no" && p.why) line(t("card.reason"), p.why, " why");
  return out;
}

function optionHead(item: OptionItem, selected: boolean): HTMLElement {
  const c = item.choice;
  const head = el("div", "opt-head");
  const left = el("div", "opt-head-l");
  left.append(
    el("span", "opt-num", item.num),
    el("span", `opt-ar${item.dir ? ` d-${item.dir}` : " tap"}`, item.arrow),
    el("span", "opt-label", c.label),
  );
  if (needsHold(c) && selected) {
    const dot = el("span", "opt-sel-dot");
    dot.setAttribute("aria-hidden", "true");
    left.appendChild(dot);
  }
  const right = el("div", "opt-head-r");
  if (c.recommended) right.appendChild(el("span", "opt-rec", t("card.recommended")));
  const rev = reversibleText(c.plain);
  if (rev) {
    const isNo = c.plain!.reversible === "no";
    const badge = el("span", `opt-rev ${isNo ? "no" : "yes"}`);
    if (isNo) {
      const tick = el("span", "rev-tick");
      tick.setAttribute("aria-hidden", "true");
      badge.appendChild(tick);
    }
    badge.appendChild(document.createTextNode(rev));
    right.appendChild(badge);
  }
  head.append(left, right);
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
    const badge = el("span", "opts-multi-badge", t(src === "hint" && ui.multiOn?.[ui.step] === undefined ? "card.multiBadgeHint" : "card.multiBadge", { n, total }));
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

/** Multi-select rows: check boxes (no swipe arrows), any number checked, the focused row shows its details. */
function multiOptionList(card: Card, ui: CardUi, compact: boolean): HTMLElement {
  const rows = multiRowsOf(card, ui.step);
  const checked = new Set(checkedOf(card, ui, ui.step));
  const focus = ui.focus?.[ui.step];
  const ol = el("ol", `opts${compact ? " compact" : ""}`);
  ol.dataset.select = "multi";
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
    left.append(checkBox(), el("span", "opt-label", c.label));
    if (needsHold(c) && on) {
      const dot = el("span", "opt-sel-dot");
      dot.setAttribute("aria-hidden", "true");
      left.appendChild(dot);
    }
    const right = el("div", "opt-head-r");
    if (showRec) right.appendChild(el("span", "opt-rec", t("card.recommended")));
    const rev = reversibleText(c.plain);
    if (rev) {
      const isNo = c.plain!.reversible === "no";
      const badge = el("span", `opt-rev ${isNo ? "no" : "yes"}`);
      if (isNo) {
        const tick = el("span", "rev-tick");
        tick.setAttribute("aria-hidden", "true");
        badge.appendChild(tick);
      }
      badge.appendChild(document.createTextNode(rev));
      right.appendChild(badge);
    }
    head.append(left, right);
    btn.appendChild(head);
    if (focused) {
      const lines = plainLines(c);
      if (lines.length) {
        const details = el("div", "opt-details");
        details.append(...lines);
        btn.appendChild(details);
      }
    } else {
      const summary = compactSummaryText(c);
      if (summary) btn.appendChild(el("p", "opt-compact", summary));
    }
    li.appendChild(btn);
    ol.appendChild(li);
  });
  if (offersAnswerComment(card)) ol.appendChild(answerCommentRow(card, ui));
  return ol;
}

/** Layer 2 for the question on screen: selectable option rows (arrow + mono index 01-04). */
function optionList(card: Card, ui: CardUi, compact: boolean): HTMLElement {
  if (multiActive(card, ui, ui.step)) return multiOptionList(card, ui, compact);
  const items = listStepOptions(card, ui.step);
  const active = selectedOptionFor(card, ui);
  const ol = el("ol", `opts${compact ? " compact" : ""}`);
  ol.setAttribute("data-testid", "layer2");
  ol.setAttribute("role", "listbox");
  ol.setAttribute("aria-label", t("card.optionsAria"));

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
    btn.appendChild(optionHead(item, selected));

    if (selected) {
      const lines = plainLines(item.choice);
      if (lines.length) {
        const details = el("div", "opt-details");
        details.append(...lines);
        btn.appendChild(details);
      }
    } else {
      const summary = compactSummaryText(item.choice);
      if (summary) btn.appendChild(el("p", "opt-compact", summary));
    }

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

/** One line preview of a saved comment answer (whitespace collapsed). */
export function commentPreview(text: string, max = 80): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
}

/**
 * 「コメントで答える」: the last row of a multi-question card's option list. Tapping it opens the
 * comment drawer in per-question answer mode. Once answered it shows a preview and an edit cue.
 * It is a tap row only: swipes and arrow keys always pick the 4 edge options.
 */
function answerCommentRow(card: Card, ui: CardUi): HTMLElement {
  const saved = commentAnswerOf(ui, ui.step);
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
  btn.setAttribute("aria-label", saved ? t("card.answerCommentEditAria", { step, text: commentPreview(saved.comment, 120) }) : t("card.answerCommentAria", { step }));
  const head = el("div", "opt-head");
  const left = el("div", "opt-head-l");
  left.append(commentIcon(), el("span", "opt-label oc-label", t("card.answerComment")));
  const right = el("div", "opt-head-r");
  if (saved) {
    const badge = el("span", "oc-badge", t("card.answerCommentDone"));
    badge.setAttribute("data-testid", "opt-comment-badge");
    right.append(badge, el("span", "oc-edit", t("card.answerCommentEdit")));
  }
  head.append(left, right);
  btn.appendChild(head);
  if (saved) {
    const pv = el("p", "oc-preview", commentPreview(saved.comment));
    pv.setAttribute("data-testid", "opt-comment-preview");
    btn.appendChild(pv);
  } else {
    btn.appendChild(el("p", "opt-compact oc-hint", t("card.answerCommentHint")));
  }
  li.appendChild(btn);
  return li;
}

function layerOne(card: Card, compact: boolean): HTMLElement {
  const L = card.layers;
  const sec = el("section", "l1");
  sec.setAttribute("data-testid", "layer1");
  const seqRaw = !L.plain && isSequence(card);
  if (!L.plain) {
    const np = el("p", "l1-noplain", t(seqRaw ? "card.noPlain.sequence" : "card.noPlain"));
    np.setAttribute("data-testid", "no-plain");
    sec.appendChild(np);
  }
  if (!seqRaw) {
    const h = el("h2", "l1-decide");
    h.setAttribute("data-testid", "card-decide");
    appendRichText(h, L.decide || card.question || card.title);
    sec.appendChild(h);
  }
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
  if (L.terms.length) {
    const dl = el("dl", "l1-terms");
    dl.setAttribute("data-testid", "card-terms");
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
      // Answered in the owner's own words: a compact badge + one-line preview.
      const done = el("p", "seq-done is-comment");
      done.setAttribute("data-testid", `seq-done-${i}`);
      done.dataset.via = "comment";
      done.append(el("span", "sd-num", `${i + 1}.`), el("span", "sd-badge", t("card.seqDoneComment")), el("span", "sd-text", commentPreview(pick.comment, 60)));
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
  const label =
    mode === "multi-empty"
      ? rec
        ? t("card.confirmMultiEmptyRec", { label: rec })
        : t("card.confirmMultiEmpty")
      : multi && mode === "next"
        ? t("card.confirmMultiNext", { n })
        : multi && mode === "tap"
          ? t("card.confirmMulti", { n })
          : mode === "next"
            ? t("card.confirmNext")
            : mode === "review-hold"
              ? t("card.confirmReview")
              : hard
                ? t("card.confirmHold")
                : t("card.confirmChoice");
  const hintText = mode === "multi-empty" ? "SELECT" : mode === "next" ? "NEXT" : mode === "review-hold" ? "REVIEW" : hard ? "HOLD 0.65s" : "TAP";

  const btn = el("button", "card-confirm-bar");
  btn.type = "button";
  btn.dataset.holdConfirm = "card";
  btn.dataset.irreversible = String(hard);
  btn.dataset.confirmMode = mode;
  btn.setAttribute("data-testid", "card-confirm-btn");
  btn.setAttribute("aria-label", hard ? t("card.holdAria") : label);
  // 0 checked: still focusable and announced (never `disabled`); a press only explains what to do.
  if (mode === "multi-empty") btn.setAttribute("aria-disabled", "true");

  const sweep = el("span", "hold-sweep");
  sweep.setAttribute("aria-hidden", "true");

  const left = el("span", "cc-left");
  if (showDot) {
    const dot = el("span", "cc-dot");
    dot.setAttribute("aria-hidden", "true");
    left.appendChild(dot);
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

  sw.append(prev, counter, next);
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

export interface RenderCardCallbacks {
  onMediaChange?: () => void;
}

/** Fills `root` (the #card article) with the architectural card. */
export function renderCardContent(
  root: HTMLElement,
  card: Card,
  ui: CardUi,
  pos: CardPosition = { index: 1, total: 1 },
  callbacks?: RenderCardCallbacks,
): void {
  const media = card.media[0];
  const compact = card.media.length > 0;
  root.classList.toggle("text", !compact);
  root.classList.toggle("risk-hard", card.risk.irreversible);
  root.classList.toggle("risk-soft", !card.risk.irreversible && card.risk.suspected);
  root.dataset.kind = card.kind;

  // Card Meta Header: Bot avatar + Name + #issue + compact 原文 pill only (Comment moved to lower thumb zone)
  const head = el("header", "card-head");
  const idm = /^([A-Z][A-Z0-9]*-\d+)[:：]?\s+(.+)$/.exec(card.title);
  const title = el("span", "card-title", idm ? idm[2] : card.title);
  title.setAttribute("data-testid", "card-title");
  title.title = card.title;

  const who = el("div", "card-who");
  const meta = el("div", "who-meta");
  meta.append(el("span", "item-no", `#${card.itemNumber}`));
  if (idm) meta.append(el("span", "card-id", idm[1]));
  meta.append(el("span", "meta-sep", "·"), title);
  if (card.chatTitle) {
    // Side-chat source: one-line pill beside the bot name (Home cards keep the plain name row).
    const top = el("div", "who-top");
    const pill = el("span", "chat-pill", card.chatTitle);
    pill.setAttribute("data-testid", "card-chat-pill");
    pill.title = t("card.session", { title: card.chatTitle });
    top.append(el("span", "bot-chip", card.botName), pill);
    who.append(top, meta);
  } else {
    who.append(el("span", "bot-chip", card.botName), meta);
  }

  const face = avatarImg(card.botName, "bot-av-card");
  face.setAttribute("data-testid", "card-bot-avatar");

  const actions = el("div", "head-actions");
  const snoozeBtn = tapButton("snooze", "pill-act pill-snooze", "", t("card.snoozeAria"), "card-snooze-btn");
  snoozeBtn.title = t("card.snooze30m");
  snoozeBtn.appendChild(clockIcon());
  actions.append(
    snoozeBtn,
    tapButton("original", "pill-act", t("card.original"), t("card.originalAria"), "card-original-btn"),
  );

  const metaWrap = el("div", "card-meta-wrap");
  metaWrap.appendChild(who);
  if (typeof card.expiresAt === "number" && Number.isFinite(card.expiresAt)) {
    const countdown = el("span", "card-countdown");
    countdown.setAttribute("data-testid", "card-countdown");
    countdown.setAttribute("role", "timer");
    updateCountdownBadge(countdown, card.expiresAt);
    metaWrap.appendChild(countdown);
  }
  head.append(face, metaWrap, actions);
  root.appendChild(head);

  // Middle scrollable container (overflow stays hidden on normal screens; enables vertical scroll ONLY on constrained screens like 320×568)
  const scroll = el("div", "card-scroll");
  scroll.setAttribute("data-testid", "card-scroll");

  // Surgical Minimal Signal Red Notice Strip (Zero pink/red background wash!)
  if (card.risk.irreversible) {
    const r = el("div", "risk-band");
    r.setAttribute("data-testid", "risk-banner");
    r.setAttribute("role", "note");
    const left = el("span", "risk-left");
    const dot = el("span", "signal-dot");
    dot.setAttribute("aria-hidden", "true");
    left.append(dot, el("span", "", t("card.irreversibleOptions")));
    r.append(left, el("span", "risk-hint", t("card.riskHint")));
    scroll.appendChild(r);
  } else if (card.risk.suspected) {
    const r = el("div", "risk-note", t("card.riskSuspected"));
    r.setAttribute("data-testid", "risk-note");
    scroll.appendChild(r);
  }

  const mediaBlock = renderCardMedia(card, {
    viewMode: ui.mediaView,
    compareA: ui.compareA,
    compareB: ui.compareB,
    comparePct: ui.comparePct,
    onPctChange: (pct) => {
      ui.comparePct = pct;
    },
    onPairChange: (beforeIdx, afterIdx) => {
      ui.compareA = beforeIdx;
      ui.compareB = afterIdx;
      callbacks?.onMediaChange?.();
    },
  });
  if (mediaBlock) {
    if (card.media.length === 1 && media && media.kind !== "audio" && media.aspect < 1) root.classList.add("has-portrait");
    scroll.appendChild(mediaBlock);
  }

  scroll.appendChild(layerOne(card, false));
  (card.layers.codeBlocks ?? []).forEach((block, idx) => {
    const isOpen = ui.codeOpen?.[idx] ?? idx === 0;
    scroll.appendChild(renderCodeBlock(block, idx, isOpen));
  });
  const links = cardLinksStrip(card);
  if (links) scroll.appendChild(links);
  if (isSequence(card)) scroll.appendChild(sequenceBar(card, ui));
  const optsHead = optionsHead(card, ui);
  if (optsHead) scroll.appendChild(optsHead);
  scroll.appendChild(optionList(card, ui, compact));

  if (ui.note) {
    const n = el("p", "note-chip");
    n.setAttribute("data-testid", "card-note");
    n.append(el("strong", "", t("card.note")), document.createTextNode(" "));
    appendRichText(n, ui.note);
    scroll.appendChild(n);
  }

  root.appendChild(scroll);

  // In-card bottom action row (switcher + confirm pill), pinned outside the scroll area.
  root.appendChild(inCardBottomRow(card, ui, pos));
}

/** Layer 3: the bot's original text, every option in full, and the links. */
export function renderOriginal(body: HTMLElement, card: Card): void {
  body.replaceChildren();
  const h = el("h3", "or-decide");
  appendRichText(h, card.layers.decide || card.question);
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
  const pre = el("p", "or-text");
  appendRichText(pre, orig || t("original.none"));
  pre.setAttribute("data-testid", "orig-text");
  s1.appendChild(pre);

  const qs = card.questions.length ? card.questions : [{ index: 0, prompt: card.question, choices: card.choices, more: [] }];
  const s2 = sec(t("original.options"));
  qs.forEach((q, qi) => {
    if (qs.length > 1 || q.prompt) {
      const qp = el("p", "or-q", qs.length > 1 ? `${t("card.questionStep", { step: qi + 1, n: qs.length })}: ` : "");
      appendRichText(qp, q.prompt);
      s2.appendChild(qp);
    }
    const ul = el("ul", "or-opts");
    const all: Array<[string, ChoiceOption]> = [];
    for (const d of ["right", "left", "up", "down"] as Direction[]) {
      const c = qi === 0 ? card.choices[d] : q.choices[d];
      if (c) all.push([ARROW[d], c]);
    }
    q.more.forEach((c) => all.push([MORE_GLYPH, c]));
    for (const [mark, c] of all) {
      const li = el("li");
      const b = el("b", "", `${mark} `);
      appendRichText(b, `${c.label}${c.recommended ? ` (${t("card.recommended")})` : ""}`);
      li.append(b);
      if (c.detail) {
        const d = el("span");
        appendRichText(d, c.detail);
        li.appendChild(d);
      }
      ul.appendChild(li);
    }
    s2.appendChild(ul);
  });

  if (card.layers.terms.length) {
    const s3 = sec(t("original.term"));
    const dl = el("dl", "or-terms");
    for (const t of card.layers.terms) {
      const dd = el("dd");
      appendRichText(dd, t.note);
      dl.append(el("dt", "", t.word), dd);
    }
    s3.appendChild(dl);
  }
  if (card.doneMeans) {
    const done = el("p", "or-text");
    appendRichText(done, card.doneMeans);
    sec(t("original.doneMeans")).appendChild(done);
  }

  const s4 = sec(t("original.links"));
  const ul = el("ul", "or-links");
  ul.setAttribute("data-testid", "orig-links");
  if (!card.links.length) ul.appendChild(el("li", "none", t("original.noLinks")));
  for (const l of card.links) {
    const li = el("li");
    const href = sanitizeHttpUrl(l.url);
    if (href) {
      const a = el("a", "", l.title || href);
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      li.appendChild(a);
    } else {
      li.textContent = `${l.kind}: ${l.title}`;
    }
    ul.appendChild(li);
  }
  s4.appendChild(ul);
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
  for (const lex of root.querySelectorAll<HTMLElement>(".l1-terms .term.lex")) lex.hidden = false;
  const over = () => root.scrollHeight > root.clientHeight + 1 || (!!sc && sc.scrollHeight > sc.clientHeight + 1);
  let level = 0;
  while (over() && level < levels.length) root.classList.add(levels[level++]!);
  if (over()) root.dataset.overflow = "true";
  const title = root.querySelector<HTMLElement>(".card-title");
  if (title) {
    title.hidden = false;
    if (title.clientWidth < 36) title.hidden = true;
  }
  root.dataset.density = String(level);
  return level;
}
