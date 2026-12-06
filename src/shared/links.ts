// URL handling for card text: finds http(s) links in bot-written text so the client can
// render them as real <a target="_blank"> elements (DOM only, never innerHTML).
// Only http: and https: are ever turned into links; everything else stays plain text.

import { allChoices, type Card } from "./types";

export type LinkSegment = { kind: "text"; text: string } | { kind: "link"; text: string; href: string };

export interface CardUrl {
  href: string;
  label: string;
}

/** Longest URL we turn into a link; longer strings stay text. */
export const URL_MAX = 2048;
/** Pills shown in the `.card-links` strip. */
export const CARD_LINKS_MAX = 12;

/** Delimiters that end a sentence or a quote in Japanese text; never part of a URL tail. */
const JA_TAIL = /[\s　-〿！-／：-＠［-｀｛-･]+$/u;
/** ASCII punctuation that usually closes a sentence rather than the URL. */
const ASCII_TAIL = /[.,;:!?'"*]$/;

function count(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}

/** Drops trailing sentence punctuation and unmatched closing brackets; keeps `Foo_(bar)`. */
export function trimUrlTail(raw: string): string {
  let s = raw.replace(JA_TAIL, "");
  for (;;) {
    const before = s;
    s = s.replace(JA_TAIL, "");
    if (ASCII_TAIL.test(s)) s = s.slice(0, -1);
    else if (s.endsWith(")") && count(s, ")") > count(s, "(")) s = s.slice(0, -1);
    else if (s.endsWith("]") && count(s, "]") > count(s, "[")) s = s.slice(0, -1);
    else if (s.endsWith(">")) s = s.slice(0, -1);
    if (s === before) return s;
  }
}

/** Returns the normalized href for an http(s) URL, or null for anything else. */
export function sanitizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = trimUrlTail(raw.trim());
  if (!s || s.length > URL_MAX) return null;
  // Whitespace or control characters inside a URL are never legitimate here.
  if (/[\s\u0000-\u001F\u007F]/.test(s)) return null;
  if (!/^https?:\/\//i.test(s)) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!u.hostname) return null;
  // `https://trusted.example@evil.example` reads as one host and goes to another.
  if (u.username || u.password) return null;
  return u.href;
}

// [label](https://...) with one level of balanced parentheses inside the URL.
const MD_LINK = /\[([^\]\n]{1,300})\]\((https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)\)/gi;
// Bare URLs: ASCII URL characters only, so Japanese text right after a URL is never swallowed.
const BARE_URL = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;

function bare(text: string, out: LinkSegment[]): void {
  let last = 0;
  for (const m of text.matchAll(BARE_URL)) {
    const start = m.index ?? 0;
    const urlText = trimUrlTail(m[0]);
    const href = sanitizeHttpUrl(urlText);
    if (!href) continue;
    if (start > last) out.push({ kind: "text", text: text.slice(last, start) });
    out.push({ kind: "link", text: urlText, href });
    last = start + urlText.length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
}

/** Splits text into plain text and http(s) link segments (Markdown links and bare URLs). */
export function parseLinkSegments(raw: string): LinkSegment[] {
  const text = String(raw ?? "");
  const out: LinkSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(MD_LINK)) {
    const start = m.index ?? 0;
    const href = sanitizeHttpUrl(m[2]);
    if (!href) continue;
    if (start > last) bare(text.slice(last, start), out);
    out.push({ kind: "link", text: m[1]!.trim() || href, href });
    last = start + m[0].length;
  }
  if (last < text.length) bare(text.slice(last), out);
  // Merge adjacent text segments so callers get the fewest nodes.
  const merged: LinkSegment[] = [];
  for (const seg of out) {
    const prev = merged[merged.length - 1];
    if (seg.kind === "text" && prev?.kind === "text") prev.text += seg.text;
    else merged.push({ ...seg });
  }
  return merged;
}

/** Short readable label for a pill: host + path, without the scheme. */
export function shortUrlLabel(href: string): string {
  try {
    const u = new URL(href);
    const path = u.pathname === "/" ? "" : u.pathname;
    const s = `${u.host}${path}${u.search}`;
    return s.length > 48 ? `${s.slice(0, 47)}…` : s;
  } catch {
    return href.slice(0, 48);
  }
}

type LinkSource = Pick<Card, "layers" | "questions" | "question" | "choices" | "links"> & Partial<Pick<Card, "body" | "gist">>;

/**
 * Every http(s) URL of the active ask (layer 1, prompts, options, original text) merged with
 * `card.links`, deduplicated by normalized href and capped at CARD_LINKS_MAX.
 */
export function extractCardUrls(card: LinkSource): CardUrl[] {
  const out: CardUrl[] = [];
  const seen = new Set<string>();
  const add = (href: string | null, label: string) => {
    if (!href || seen.has(href) || out.length >= CARD_LINKS_MAX) return;
    seen.add(href);
    const l = label.trim();
    out.push({ href, label: l && l !== href && sanitizeHttpUrl(l) !== href ? l.slice(0, 60) : shortUrlLabel(href) });
  };
  const texts: string[] = [];
  const L = card.layers;
  texts.push(L.decide, L.stopped ?? "", L.reassurance ?? "", ...L.terms.map((t) => t.note));
  const qs = card.questions.length ? card.questions : [{ index: 0, prompt: card.question, choices: card.choices, more: [] }];
  for (const q of qs) {
    texts.push(q.prompt);
    for (const c of allChoices(q.choices, q.more)) texts.push(c.label, c.detail ?? "");
  }
  texts.push(L.original || card.body || card.gist || "");
  for (const t of texts) {
    if (!t) continue;
    for (const seg of parseLinkSegments(t)) if (seg.kind === "link") add(seg.href, seg.text);
  }
  for (const l of card.links ?? []) add(sanitizeHttpUrl(l.url), l.title || "");
  return out;
}
