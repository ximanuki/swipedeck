// Text-first card (layers 1-3) for the SWIPEDECK Smoked Slate shell (any color scheme).
// Builds DOM strictly with textContent: nothing from a bot is ever parsed as HTML.
// Interactive controls use <button data-tap data-act=…>; main.ts routes taps through the
// gesture tracker so a swipe starting on a card control still swipes cleanly.

import type { AnswerPick, Card, ChoiceMap, ChoiceOption, Direction, MediaAsset, PlainOption } from "../shared/types";
import { choiceForPick, needsHold } from "../shared/answer";
import { extractCardUrls, parseLinkSegments, sanitizeHttpUrl } from "../shared/links";
import { avatarImg } from "./avatars";
import { formatMediaTime, mediaIconSvg, mediaKindLabel, renderMedia } from "./fullscreen";

/** Per-card UI state: sequence step, answers so far, selected option per step, and ひとこと. */
export interface CardUi {
  step: number;
  picks: Array<AnswerPick | undefined>;
  selected: Array<AnswerPick | undefined>;
  armedMore: number | null;
  note: string;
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
  return a.q === b.q && a.dir === b.dir && a.more === b.more;
}

/** Resolves the currently selected option for the card's current step (defaults to first/recommended). */
export function selectedOptionFor(card: Card, ui: CardUi): OptionItem | null {
  const items = listStepOptions(card, ui.step);
  if (!items.length) return null;
  const saved = ui.selected[ui.step];
  const found = saved ? items.find((it) => samePick(it.pick, saved)) : undefined;
  const chosen = found ?? items[0]!;
  ui.selected[ui.step] = chosen.pick;
  return chosen;
}

export type ConfirmMode = "next" | "review-hold" | "direct-hold" | "tap";

/** Determines how the primary confirm trigger behaves for the active card/step. */
export function confirmModeFor(card: Card, ui: CardUi): ConfirmMode {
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
 * Prevents lone dangling Japanese particles / short technical phrases from breaking awkwardly
 * across lines while strictly using DOM text nodes (zero innerHTML).
 */
const COHESIVE_PHRASES = [
  "Mac の空き不足のみ",
  "GitHub 側の Mac の空き不足",
  "（コードの問題ではない）",
  "GitHub 側",
  "npm に出すか、",
  "0.2.1 を待って",
  "「読みやすい組み方」に",
  "Webhook イベント起動は",
  "ドキュメント構成レビューの",
];

function appendCohesiveText(parent: HTMLElement, raw: string): void {
  let cursor = 0;
  while (cursor < raw.length) {
    let bestIdx = -1;
    let bestPhrase = "";
    for (const phrase of COHESIVE_PHRASES) {
      const idx = raw.indexOf(phrase, cursor);
      if (idx >= 0 && (bestIdx === -1 || idx < bestIdx)) {
        bestIdx = idx;
        bestPhrase = phrase;
      }
    }
    if (bestIdx === -1) {
      parent.appendChild(document.createTextNode(raw.slice(cursor)));
      break;
    }
    if (bestIdx > cursor) parent.appendChild(document.createTextNode(raw.slice(cursor, bestIdx)));
    parent.appendChild(el("span", "nw", bestPhrase));
    cursor = bestIdx + bestPhrase.length;
  }
}

/**
 * Text with http(s) URLs as real links that open in a new tab. DOM only (never innerHTML);
 * `cohesive` keeps the no-break phrases of appendCohesiveText inside the plain parts.
 */
export function appendRichText(parent: HTMLElement, raw: string, cohesive = false): void {
  for (const seg of parseLinkSegments(raw)) {
    if (seg.kind === "text") {
      if (cohesive) appendCohesiveText(parent, seg.text);
      else parent.appendChild(document.createTextNode(seg.text));
      continue;
    }
    const a = el("a", "inline-link", seg.text);
    a.href = seg.href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.title = `${seg.href}（新しいタブで開く）`;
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
  nav.setAttribute("aria-label", "リンク（新しいタブで開く）");
  for (const u of urls) {
    const a = el("a", "card-link-pill");
    a.href = u.href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.title = u.href;
    a.setAttribute("data-testid", "card-link-pill");
    a.setAttribute("aria-label", `${u.label}（新しいタブで開く）`);
    a.append(externalIcon(), el("span", "clp-text", u.label));
    nav.appendChild(a);
  }
  return nav;
}

export function reversibleText(p: PlainOption | undefined): string | null {
  if (!p) return null;
  if (p.reversible === "no") return "戻せない";
  if (p.reversible === "yes") return "戻せる";
  return null;
}

/** Compact 1-line summary for unselected options so all 4 rows stay clean and scannable. */
function compactSummaryText(c: ChoiceOption): string {
  const p = c.plain;
  const parts: string[] = [];
  if (p?.effect) parts.push(p.effect);
  else if (p?.botDoes) parts.push(p.botDoes);
  else if (c.detail) parts.push(c.detail);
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
  if (p?.effect) line("起きる", p.effect);
  else if (!p && c.detail) line("起きる", c.detail);
  if (p?.botDoes) line("Bot", p.botDoes);
  if (p?.youDo) line("あなた", p.youDo, /何もしない/.test(p.youDo) ? " none" : " you");
  if (p?.reversible === "no" && p.why) line("理由", p.why, " why");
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
  if (c.recommended) right.appendChild(el("span", "opt-rec", "推奨"));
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

/** Layer 2 for the question on screen: selectable option rows (arrow + mono index 01-04). */
function optionList(card: Card, ui: CardUi, compact: boolean): HTMLElement {
  const items = listStepOptions(card, ui.step);
  const active = selectedOptionFor(card, ui);
  const ol = el("ol", `opts${compact ? " compact" : ""}`);
  ol.setAttribute("data-testid", "layer2");
  ol.setAttribute("role", "listbox");
  ol.setAttribute("aria-label", "選択肢と、選ぶと起きること");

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
    btn.setAttribute("aria-label", `${item.num} ${item.choice.label}${item.choice.recommended ? "（推奨）" : ""}${needsHold(item.choice) ? "（戻せない）" : ""}`);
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
  return ol;
}

function layerOne(card: Card, compact: boolean): HTMLElement {
  const L = card.layers;
  const sec = el("section", "l1");
  sec.setAttribute("data-testid", "layer1");
  const seqRaw = !L.plain && isSequence(card);
  if (!L.plain) {
    const np = el("p", "l1-noplain", seqRaw ? "Bot の要約なし · 原文の問いを順に表示" : "Bot の要約なし · 原文の問いをそのまま表示");
    np.setAttribute("data-testid", "no-plain");
    sec.appendChild(np);
  }
  if (!seqRaw) {
    const h = el("h2", "l1-decide");
    h.setAttribute("data-testid", "card-decide");
    appendRichText(h, L.decide || card.question || card.title, true);
    sec.appendChild(h);
  }
  if (compact) return sec;
  const row = (cls: string, k: string, v: string | undefined, id: string) => {
    if (!v) return;
    const p = el("p", `l1-row ${cls}`);
    p.setAttribute("data-testid", id);
    const val = el("span", "l1-v");
    appendRichText(val, v, true);
    p.append(el("span", "l1-k", k), val);
    sec.appendChild(p);
  };
  row("stopped", "止まっている", L.stopped, "card-stopped");
  row("reassure", "安心材料", L.reassurance, "card-reassurance");
  if (L.terms.length) {
    const dl = el("dl", "l1-terms");
    dl.setAttribute("data-testid", "card-terms");
    dl.setAttribute("aria-label", "用語");
    L.terms.forEach((t, i) => {
      const d = el("div", `term${t.source === "lexicon" ? " lex" : ""}`);
      const dd = el("dd");
      appendRichText(dd, t.note);
      if (t.source === "lexicon") {
        d.setAttribute("data-testid", `lex-term-${i}`);
        const b = tapButton("term-known", "term-known", "分かった", `${t.word} を「もう知っている言葉」に移す`, `term-known-${i}`);
        b.dataset.word = t.word;
        dd.prepend(el("span", "lex-badge", "辞書"));
        d.append(el("dt", "", t.word), dd, b);
      } else {
        d.append(el("dt", "", t.word), dd);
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
  const step = el("span", "seq-step", `問い ${ui.step + 1} / ${n}`);
  step.setAttribute("data-testid", "seq-step");
  const dots = el("span", "seq-dots");
  dots.setAttribute("aria-hidden", "true");
  for (let i = 0; i < n; i++) dots.appendChild(el("i", i < ui.step ? "done" : i === ui.step ? "now" : ""));
  bar.append(step, dots);
  if (ui.step > 0) bar.appendChild(tapButton("back", "seq-back", "← 前の問い", "前の問いに戻る"));
  wrap.appendChild(bar);
  for (let i = 0; i < ui.step; i++) {
    const pick = ui.picks[i];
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
  const label = mode === "next" ? "次の問いへ" : mode === "review-hold" ? "確認して確定" : hard ? "長押しで確定" : "この選択で決定";
  const hintText = mode === "next" ? "NEXT" : mode === "review-hold" ? "REVIEW" : hard ? "HOLD 0.65s" : "TAP";

  const btn = el("button", "card-confirm-bar");
  btn.type = "button";
  btn.dataset.holdConfirm = "card";
  btn.dataset.irreversible = String(hard);
  btn.dataset.confirmMode = mode;
  btn.setAttribute("data-testid", "card-confirm-btn");
  btn.setAttribute("aria-label", hard ? "長押しで確定（0.65 秒）" : label);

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
  sw.setAttribute("aria-label", "カード切替");

  const single = pos.total <= 1;
  const prev = el("button", "in-sw-btn");
  prev.type = "button";
  prev.dataset.tap = "";
  prev.dataset.act = "prev-card";
  prev.setAttribute("data-testid", "card-in-prev-btn");
  prev.setAttribute("aria-label", "前のカードへ");
  prev.disabled = single;
  prev.appendChild(chevronSvg("prev"));

  const counter = el("span", "in-sw-pos", `${pos.index} / ${pos.total}`);
  counter.setAttribute("data-testid", "card-in-pos");

  const next = el("button", "in-sw-btn");
  next.type = "button";
  next.dataset.tap = "";
  next.dataset.act = "next-card";
  next.setAttribute("data-testid", "card-in-next-btn");
  next.setAttribute("aria-label", "次のカードへ");
  next.disabled = single;
  next.appendChild(chevronSvg("next"));

  sw.append(prev, counter, next);
  row.append(sw, inCardConfirmBar(card, ui));
  return row;
}

/** Compact horizontally scrollable strip for 2..N unlimited media items (photos, SVGs, video, audio, files). */
function renderMediaStrip(media: MediaAsset[]): HTMLElement {
  const wrap = el("div", "card-media-strip-wrap");
  wrap.setAttribute("data-testid", "card-media-strip-wrap");

  const meta = el("div", "cm-strip-meta");
  meta.append(
    el("span", "cm-strip-count", `添付 ${media.length} 件`),
    el("span", "cm-strip-hint", "横スクロール · タップで全画面"),
  );

  const strip = el("div", "card-media-strip");
  strip.setAttribute("data-testid", "card-media-strip");
  strip.setAttribute("role", "list");
  strip.setAttribute("aria-label", `添付メディア（${media.length} 件）`);

  media.forEach((m, idx) => {
    const item = el("div", `cm-tile kind-${m.kind}`);
    item.setAttribute("role", "listitem");
    item.dataset.mediaIdx = String(idx);
    item.dataset.mediaKind = m.kind;
    item.setAttribute("data-testid", idx === 0 ? "card-media" : `card-media-tile-${idx}`);

    const badge = el("span", "cm-badge", `${idx + 1}/${media.length} ${mediaKindLabel(m.kind)}`);

    if (m.kind === "audio" && m.url) {
      const audio = document.createElement("audio");
      audio.className = "cm-audio-el";
      audio.src = m.url;
      audio.preload = "metadata";
      audio.dataset.inlineAudio = String(idx);

      const playBtn = el("button", "cm-audio-play");
      playBtn.type = "button";
      playBtn.dataset.tap = "";
      playBtn.dataset.act = "inline-audio";
      playBtn.dataset.mediaIdx = String(idx);
      playBtn.dataset.playing = "false";
      playBtn.setAttribute("data-testid", `card-audio-toggle-${idx}`);
      playBtn.setAttribute("aria-label", `${m.name} を再生`);
      playBtn.appendChild(mediaIconSvg("play", 14));

      const info = el("div", "cm-audio-info");
      const ttl = el("span", "cm-audio-name", m.name);
      const time = el("span", "cm-audio-time", "00:00");
      time.setAttribute("data-testid", `card-audio-time-${idx}`);
      info.append(ttl, time);

      const openBtn = el("button", "cm-tile-open-audio");
      openBtn.type = "button";
      openBtn.dataset.tap = "";
      openBtn.dataset.act = "open-media";
      openBtn.dataset.mediaIdx = String(idx);
      openBtn.setAttribute("data-testid", `card-media-open-${idx}`);
      openBtn.setAttribute("aria-label", `${m.name} を全画面プレーヤーで開く`);
      openBtn.textContent = "拡大";

      const row = el("div", "cm-audio-row");
      row.append(playBtn, info, openBtn);

      audio.addEventListener("loadedmetadata", () => {
        if (Number.isFinite(audio.duration)) time.textContent = formatMediaTime(audio.duration);
      });
      audio.addEventListener("timeupdate", () => {
        const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
        time.textContent = `${formatMediaTime(audio.currentTime)} / ${formatMediaTime(dur)}`;
      });
      const syncAudioBtn = () => {
        const playing = !audio.paused && !audio.ended;
        playBtn.dataset.playing = String(playing);
        playBtn.setAttribute("aria-pressed", String(playing));
        playBtn.replaceChildren(mediaIconSvg(playing ? "pause" : "play", 14));
      };
      audio.addEventListener("play", syncAudioBtn);
      audio.addEventListener("pause", syncAudioBtn);
      audio.addEventListener("ended", syncAudioBtn);

      item.append(badge, audio, row);
    } else {
      const openBtn = el("button", "cm-tile-btn");
      openBtn.type = "button";
      openBtn.dataset.tap = "";
      openBtn.dataset.act = "open-media";
      openBtn.dataset.mediaIdx = String(idx);
      openBtn.setAttribute("data-testid", `card-media-open-${idx}`);
      openBtn.setAttribute("aria-label", `${idx + 1}/${media.length} ${m.name} を全画面で開く`);

      const preview = renderMedia(m);
      openBtn.appendChild(preview);
      if (m.kind === "video") {
        const playMark = el("span", "cm-video-mark");
        playMark.setAttribute("aria-hidden", "true");
        playMark.appendChild(mediaIconSvg("play", 14));
        openBtn.appendChild(playMark);
      }
      openBtn.appendChild(badge);
      item.appendChild(openBtn);
    }
    strip.appendChild(item);
  });

  wrap.append(meta, strip);
  return wrap;
}

/** Fills `root` (the #card article) with the architectural card. */
export function renderCardContent(
  root: HTMLElement,
  card: Card,
  ui: CardUi,
  mediaEl: Element | null,
  pos: CardPosition = { index: 1, total: 1 },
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
    pill.title = `サイドチャット: ${card.chatTitle}`;
    top.append(el("span", "bot-chip", card.botName), pill);
    who.append(top, meta);
  } else {
    who.append(el("span", "bot-chip", card.botName), meta);
  }

  const face = avatarImg(card.botName, "bot-av-card");
  face.setAttribute("data-testid", "card-bot-avatar");

  const actions = el("div", "head-actions");
  actions.append(
    tapButton("original", "pill-act", "原文", "原文とリンクを開く", "card-original-btn"),
  );

  head.append(face, who, actions);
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
    left.append(dot, el("span", "", "戻せない選択肢あり"));
    r.append(left, el("span", "risk-hint", "長押しで確定"));
    scroll.appendChild(r);
  } else if (card.risk.suspected) {
    const r = el("div", "risk-note", "注意: 公開・本番などの語あり（戻せるか未記載）");
    r.setAttribute("data-testid", "risk-note");
    scroll.appendChild(r);
  }

  if (card.media.length >= 2) {
    scroll.appendChild(renderMediaStrip(card.media));
  } else if (media && mediaEl) {
    const m = el("div", media.aspect < 1 ? "card-media portrait" : "card-media");
    if (media.aspect < 1) root.classList.add("has-portrait");
    m.dataset.mediaIdx = "0";
    m.setAttribute("data-testid", "card-media");
    m.setAttribute("role", "img");
    m.setAttribute("aria-label", `${media.name}（タップで全画面）`);
    m.append(mediaEl, el("span", "tap-hint", "タップで全画面"));
    scroll.appendChild(m);
  }

  scroll.appendChild(layerOne(card, false));
  const links = cardLinksStrip(card);
  if (links) scroll.appendChild(links);
  if (isSequence(card)) scroll.appendChild(sequenceBar(card, ui));
  scroll.appendChild(optionList(card, ui, compact));

  if (ui.note) {
    const n = el("p", "note-chip");
    n.setAttribute("data-testid", "card-note");
    n.append(el("strong", "", "ひとこと"), document.createTextNode(" "));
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
  const sec = (title: string) => {
    const s = el("section", "or-sec");
    s.appendChild(el("h4", "", title));
    body.appendChild(s);
    return s;
  };
  const orig = card.layers.original || card.body || card.gist;
  const s1 = sec("Bot の原文");
  const pre = el("p", "or-text");
  appendRichText(pre, orig || "（原文なし）");
  pre.setAttribute("data-testid", "orig-text");
  s1.appendChild(pre);

  const qs = card.questions.length ? card.questions : [{ index: 0, prompt: card.question, choices: card.choices, more: [] }];
  const s2 = sec("選択肢の中身");
  qs.forEach((q, qi) => {
    if (qs.length > 1 || q.prompt) {
      const qp = el("p", "or-q", qs.length > 1 ? `問い ${qi + 1}: ` : "");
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
      appendRichText(b, `${c.label}${c.recommended ? "（推奨）" : ""}`);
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
    const s3 = sec("用語");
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
    sec("完了の定義").appendChild(done);
  }

  const s4 = sec("リンク");
  const ul = el("ul", "or-links");
  ul.setAttribute("data-testid", "orig-links");
  if (!card.links.length) ul.appendChild(el("li", "none", "リンクなし"));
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
 * (`dense`, `tight`, `terse`) cleanly first. On very small viewports (e.g. 320×568) where
 * content still exceeds the pinned inner frame, enables vertical scroll exclusively on
 * `.card-scroll` (`data-overflow="true"`) while keeping `.card-head` and `.card-bottom-row` pinned.
 */
export function fitCard(root: HTMLElement): number {
  const levels = ["dense", "tight", "terse"];
  root.classList.remove(...levels);
  root.dataset.overflow = "false";
  const sc = root.querySelector<HTMLElement>(".card-scroll");
  const lex = [...root.querySelectorAll<HTMLElement>(".l1-terms .term.lex")];
  for (const t of lex) t.hidden = false;
  const over = () => root.scrollHeight > root.clientHeight + 1 || (!!sc && sc.scrollHeight > sc.clientHeight + 1);
  let level = 0;
  while (over() && level < levels.length) root.classList.add(levels[level++]!);
  while (over() && lex.length) lex.pop()!.hidden = true;
  if (over()) root.dataset.overflow = "true";
  const title = root.querySelector<HTMLElement>(".card-title");
  if (title) {
    title.hidden = false;
    if (title.clientWidth < 36) title.hidden = true;
  }
  root.dataset.density = String(level);
  return level;
}
