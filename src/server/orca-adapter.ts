// Real Orca CLI bridge.
// Every call goes through `Bun.spawn([orcaBin, ...args])` — an argv array, never a shell string.

import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { askToCardParts, buildQuestionCard, findPendingAsk, type RawAsk, type RawAskEvent } from "./ask";
import { checkPickShape, needsHold, resolvePicks, viaFor } from "../shared/answer";
import { cleanWord, REASON_JA, sameWord } from "../shared/clarify";
import { sanitizeHttpUrl } from "../shared/links";
import { BOT_NAME_RE, isValidBotName } from "../shared/bot-name";
import { MEDIA_TYPES } from "./security";
import type {
  AnswerPick,
  BotStatus,
  Card,
  CardLink,
  ChoiceMap,
  ChoiceOption,
  ClarifyPayload,
  ClarifyReason,
  CommentPayload,
  DecisionPayload,
  Direction,
  DispatchResult,
  MediaAsset,
  RunMode,
} from "../shared/types";
import { CLARIFY_REASONS, DIRECTIONS, NOTE_MAX, UNKNOWN_TERMS_MAX } from "../shared/types";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs the Orca CLI with an argv array. Injected so tests never touch the real CLI. */
export type Runner = (args: string[]) => Promise<RunResult>;

/** Per-command timeout for the Orca CLI. Orca answers locally; 20s covers a cold start. */
export const ORCA_TIMEOUT_MS = 20_000;

export function resolveOrcaBin(): string {
  const env = process.env.SWIPEDECK_ORCA_BIN;
  if (env) return env;
  return Bun.which("orca") ?? "/Applications/Orca.app/Contents/Resources/bin/orca";
}

export function bunRunner(orcaBin: string, timeoutMs = ORCA_TIMEOUT_MS): Runner {
  return async (args: string[]) => {
    const proc = Bun.spawn([orcaBin, ...args], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    try {
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return { code, stdout, stderr };
    } finally {
      clearTimeout(timer);
    }
  };
}

// ---------------------------------------------------------------------------
// Raw Orca JSON shapes (only the fields we read; everything else is ignored)
// ---------------------------------------------------------------------------

interface RawEnvelope<T> {
  ok?: boolean;
  result?: T;
  error?: unknown;
}

export interface RawBot {
  id?: string;
  name?: string;
  paused?: boolean;
  chats?: { count?: number };
}

export interface RawReply {
  label?: string;
  detail?: string;
  recommended?: boolean;
}

export interface RawDecision {
  question?: string;
  replies?: RawReply[];
}

export interface RawItem {
  number?: number;
  owner?: { name?: string; botId?: string };
  title?: string;
  description?: string | null;
  doneMeans?: string | null;
  status?: string;
  chat?: { id?: string; kind?: string; title?: string };
  question?: {
    eventId?: string;
    text?: string;
    gist?: string;
    decisions?: RawDecision[];
  } | null;
  links?: Array<{ kind?: string; ref?: string; title?: string; url?: string }>;
}

export interface RawEvent extends RawAskEvent {
  /** Who wrote the event: `owner` comments end a bot's turn. */
  actor?: { kind?: string; botId?: string; chatId?: string };
  data?: RawAskEvent["data"] & {
    images?: Array<{ path?: string; name?: string; bytes?: number }>;
    files?: Array<{ path?: string; name?: string; bytes?: number }>;
    /** Status events: the item moved from `from` to `to`. */
    from?: string;
    to?: string;
  };
}

/** `orca bot item list --json` result. `nextCursor` is set while more pages remain. */
export interface RawItemList {
  items?: RawItem[];
  counts?: Record<string, number>;
  nextCursor?: string | null;
}

/** `orca bot item show --json` result. Events come oldest first; `nextCursor` pages forward. */
export interface RawItemShow {
  item?: RawItem;
  events?: RawEvent[];
  nextCursor?: string | null;
}

export function parseJson<T>(stdout: string): T {
  const env = JSON.parse(stdout) as RawEnvelope<T>;
  if (env.ok === false || env.result === undefined) {
    throw new Error(`orca returned an error: ${JSON.stringify(env.error ?? "no result")}`);
  }
  return env.result;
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

function cloneMap(m: ChoiceMap): ChoiceMap {
  return {
    right: m.right ? { ...m.right } : null,
    left: m.left ? { ...m.left } : null,
    up: m.up ? { ...m.up } : null,
    down: m.down ? { ...m.down } : null,
  };
}

/**
 * Legacy `item.question.decisions` -> choices. Same rule as asks: recommended (or the first)
 * on the right, then left, up, down (4th reply); a 5th reply goes to the tap rows.
 * Fewer than 2 replies -> the fixed review choices.
 */
export function buildChoices(decisions: RawDecision[] | undefined): { mode: "fixed" | "dynamic"; choices: ChoiceMap; more: ChoiceOption[] } {
  const replies = decisions?.[0]?.replies ?? [];
  if (replies.filter((r) => typeof r?.label === "string" && r.label.trim()).length < 2) {
    return { mode: "fixed", choices: cloneMap(FIXED_CHOICES), more: [] };
  }
  const q = buildQuestionCard(legacyQuestion(decisions![0]!), 0);
  return { mode: "dynamic", choices: q.choices, more: q.more };
}

function legacyQuestion(d: RawDecision): { prompt: string; options: Array<{ label?: string; detail?: string }>; recommended?: number } {
  const replies = d.replies ?? [];
  const rec = replies.findIndex((r) => r?.recommended === true);
  return {
    prompt: String(d.question ?? ""),
    options: replies.map((r) => ({ ...(r?.label !== undefined ? { label: r.label } : {}), ...(r?.detail !== undefined ? { detail: r.detail } : {}) })),
    ...(rec >= 0 ? { recommended: rec } : {}),
  };
}

/** Legacy `item.question` in the ask shape, so both go through the same mapping. */
function legacyAsk(q: NonNullable<RawItem["question"]>): RawAsk | null {
  const ds = (q.decisions ?? []).filter((d) => (d.replies ?? []).length > 0);
  if (ds.length === 0) return null;
  return { context: String(q.text ?? ""), questions: ds.map(legacyQuestion) };
}

export type RegisterMedia = (path: string, name: string) => { id: string; mime: string; size: number } | null;

function guessAspect(name: string): number {
  // Real dimensions are unknown until the browser loads the media; the client corrects
  // the aspect on load. Video and images default to 16:9 (most bot deliverables).
  if (/portrait|9x16|9-16|vertical|縦/i.test(name)) return 9 / 16;
  return 16 / 9;
}

export function mediaKind(mime: string): MediaAsset["kind"] {
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "image/svg+xml") return "svg";
  if (mime.startsWith("image/")) return "image";
  return "file";
}

/** `@"<absolute path>"` as Orca writes a non-image attachment into the event text. */
// The mention starts a line or follows whitespace, `(`, `:`, `[`, a CJK delimiter (U+3000–303F) or
// full-width punctuation only (U+FF01–FF0F, FF1A–FF20, FF3B–FF40, FF5B–FF65, e.g. `見て：@"…"`).
// A letter, digit or e-mail character right before `@` (`me@"…"`, full-width `ｕｓｅｒ@"…"`) never starts one.
const INLINE_MEDIA_SOURCE = String.raw`(?:^|[\s(:[\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65])@"((?:\/|[A-Za-z]:[\\/])[^"\r\n]+)"`;

function isMediaPath(path: string): boolean {
  return Object.prototype.hasOwnProperty.call(MEDIA_TYPES, extname(path).toLowerCase());
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || "media";
}

/**
 * Attachments Orca mentions inline as `@"<absolute path>"` in `data.ask.context` / `data.text`
 * (non-image files attached with `--file`). Only media extensions, de-duplicated in order.
 * The paths are only candidates: `register` (checkMediaPath) still decides what is served.
 */
export function extractInlineMediaPaths(ev: RawEvent): Array<{ path: string; name: string }> {
  const out: Array<{ path: string; name: string }> = [];
  const seen = new Set<string>();
  for (const text of [ev.data?.ask?.context, ev.data?.text]) {
    if (typeof text !== "string" || !text.includes('@"')) continue;
    for (const m of text.matchAll(new RegExp(INLINE_MEDIA_SOURCE, "gm"))) {
      const path = m[1]!;
      if (seen.has(path) || !isMediaPath(path)) continue;
      seen.add(path);
      out.push({ path, name: baseName(path) });
    }
  }
  return out;
}

/** Removes `@"<absolute media path>"` mentions (shown as media instead) and the blank lines they leave. */
export function stripInlineMediaMentions(text: string): string {
  const s = String(text ?? "");
  if (!s.includes('@"')) return s;
  return s
    .replace(new RegExp(INLINE_MEDIA_SOURCE, "gm"), (m: string, path: string) => (isMediaPath(path) ? m.slice(0, m.indexOf('@"')) : m))
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function collectMedia(events: RawEvent[] | undefined, register: RegisterMedia): MediaAsset[] {
  const out: MediaAsset[] = [];
  const seen = new Set<string>();
  // Two spellings of one file (`a.png`, `root//a.png`) resolve to the same registry entry.
  const seenIds = new Set<string>();
  for (const ev of events ?? []) {
    const list = [...(ev.data?.images ?? []), ...(ev.data?.files ?? []), ...extractInlineMediaPaths(ev)];
    for (const f of list) {
      if (!f?.path || seen.has(f.path)) continue;
      seen.add(f.path);
      const name = f.name || baseName(f.path);
      const entry = register(f.path, name);
      if (!entry || seenIds.has(entry.id)) continue;
      seenIds.add(entry.id);
      out.push({
        id: entry.id,
        kind: mediaKind(entry.mime),
        name,
        aspect: guessAspect(name),
        mime: entry.mime,
        url: `/api/media/${entry.id}`,
        bytes: entry.size,
      });
    }
  }
  return out;
}

/**
 * True for an event that starts or closes an ask cycle: an owner comment, an answer, an ask,
 * or the item leaving needs-you. Media before such an event belongs to an earlier turn.
 */
export function isCycleBoundary(ev: RawEvent): boolean {
  if (ev.actor?.kind === "owner") return true;
  if (typeof ev.data?.answers === "string") return true;
  if ((ev.data?.ask?.questions?.length ?? 0) > 0) return true;
  if (ev.kind === "status" && /^needs[-_]you$/.test(String(ev.data?.from ?? ""))) return true;
  return false;
}

function yieldsMedia(ev: RawEvent, register: RegisterMedia): boolean {
  return collectMedia([ev], register).length > 0;
}

/**
 * The events whose media belong to the current turn (0 or 1 event). Events are oldest first.
 * The ask event itself wins when it carries valid media; otherwise the scan walks back from
 * just before the ask (or from the newest event when there is no ask), stops at the first
 * cycle boundary, and keeps only the most recent event that yields valid registered media.
 */
export function selectActiveMediaEvents(events: RawEvent[] | undefined, targetEventId: string | undefined, register: RegisterMedia): RawEvent[] {
  const list = events ?? [];
  const askIdx = targetEventId ? list.findIndex((ev) => ev.id === targetEventId) : -1;
  if (askIdx >= 0 && yieldsMedia(list[askIdx]!, register)) return [list[askIdx]!];
  const start = askIdx >= 0 ? askIdx - 1 : list.length - 1;
  for (let i = start; i >= 0; i--) {
    const ev = list[i]!;
    if (isCycleBoundary(ev)) break;
    if (yieldsMedia(ev, register)) return [ev];
  }
  return [];
}

/** Media of the current turn only: history behind an owner reply or an earlier ask is ignored. */
export function collectActiveMedia(events: RawEvent[] | undefined, targetEventId: string | undefined, register: RegisterMedia): MediaAsset[] {
  return collectMedia(selectActiveMediaEvents(events, targetEventId, register), register);
}

/**
 * The newest bot text of the current turn (events oldest first). Scans back from the newest event
 * and stops at the first cycle boundary; owner comments and status events never count. The active
 * ask (`targetEventId`) is skipped instead of stopping the scan when it has no context and no text.
 * Returns "" when the current turn has no bot text.
 */
export function latestActiveTurnText(events: RawEvent[] | undefined, targetEventId?: string): string {
  const list = events ?? [];
  for (let i = list.length - 1; i >= 0; i--) {
    const ev = list[i]!;
    // The active ask with no words of its own is not a boundary: the bot's comments just before it
    // in the same turn explain it, and are better than a stale item description.
    if (targetEventId && ev.id === targetEventId && !ev.data?.ask?.context?.trim() && !ev.data?.text?.trim()) continue;
    if (isCycleBoundary(ev)) break;
    if (ev.actor?.kind === "owner" || ev.kind === "status") continue;
    const text = ev.data?.text;
    if (typeof text === "string" && text.trim()) return text;
  }
  return "";
}

function mapLinks(item: RawItem): CardLink[] {
  return (item.links ?? []).map((l) => {
    const link: CardLink = { kind: String(l.kind ?? "link"), title: String(l.title ?? l.ref ?? "") };
    const url = sanitizeHttpUrl(l.url) ?? sanitizeHttpUrl(l.ref);
    if (url) link.url = url;
    return link;
  });
}

export function mapItemToCard(botName: string, item: RawItem, events: RawEvent[] | undefined, register: RegisterMedia): Card {
  const number = Number(item.number);
  // A bot that received a SWIPEDECK answer moves the item to in-progress; Orca never marks
  // that ask answered (no data.answers), so only a needs-you item can have a pending ask.
  const open = item.status === undefined || /^needs[-_]you$/.test(String(item.status));
  const pending = open ? findPendingAsk(events) : null;
  const legacy = open ? (item.question ?? undefined) : undefined;
  // Only the current turn's media: attachments from earlier asks stay in the history.
  const media = collectActiveMedia(events, pending?.eventId ?? legacy?.eventId, register);
  const ask: RawAsk | null = pending?.ask ?? (legacy ? legacyAsk(legacy) : null);
  // 原文: the active ask's own words first, then the current turn's bot text; the item
  // description is only the last resort (it is often stale, written when the item was opened).
  // Inline `@"<media path>"` mentions were turned into media above; the text never shows them.
  const shown = (t: string | null | undefined) => stripInlineMediaMentions(String(t ?? "")).trim();
  const resolvedOriginal =
    shown(pending?.ask.context) ||
    shown(pending?.text) ||
    shown(legacy?.text) ||
    shown(latestActiveTurnText(events, pending?.eventId)) ||
    shown(item.description);
  const card: Card = {
    id: `orca:${botName}:${number}`,
    source: "live",
    botName: item.owner?.name || botName,
    itemNumber: number,
    title: String(item.title ?? `#${number}`),
    gist: stripInlineMediaMentions(String(legacy?.gist ?? item.description ?? "")),
    body: resolvedOriginal,
    doneMeans: String(item.doneMeans ?? ""),
    mode: "fixed",
    question: "",
    choices: cloneMap(FIXED_CHOICES),
    media,
    links: mapLinks(item),
    status: String(item.status ?? "needs_you"),
    kind: media.length ? "review" : "open",
    layers: { plain: false, decide: String(item.title ?? ""), terms: [], original: resolvedOriginal },
    questions: [],
    risk: { irreversible: false, suspected: false },
  };
  if (ask && (ask.questions ?? []).length > 0) {
    const effectiveAsk: RawAsk = { ...ask, context: shown(ask.context) || resolvedOriginal };
    const parts = askToCardParts(effectiveAsk, media.length > 0);
    card.questions = parts.questions;
    card.layers = { ...parts.layers, original: resolvedOriginal };
    card.kind = parts.kind;
    card.risk = parts.risk;
    const first = parts.questions[0]!;
    const hasReplies = !!first.choices.right;
    card.mode = hasReplies ? "dynamic" : "fixed";
    card.choices = hasReplies ? first.choices : cloneMap(media.length ? FIXED_CHOICES : OPEN_CHOICES);
    card.question = first.prompt;
  } else {
    card.choices = cloneMap(media.length ? FIXED_CHOICES : OPEN_CHOICES);
    card.question = card.layers.decide;
  }
  const eventId = pending?.eventId ?? legacy?.eventId;
  if (eventId) card.eventId = eventId;
  // Side-chat source pill: only for a real non-home chat with a title (control chars stripped, bounded).
  const chatKind = typeof item.chat?.kind === "string" ? item.chat.kind.trim() : "";
  const chatTitle = typeof item.chat?.title === "string" ? item.chat.title.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim().slice(0, 120) : "";
  if (chatKind && chatKind !== "home" && chatTitle) {
    card.chatTitle = chatTitle;
    card.chatKind = chatKind.slice(0, 32);
  }
  return card;
}

export function ledFor(b: { paused: boolean; needsYou: number; inProgress: number }): BotStatus["led"] {
  if (b.needsYou > 0) return "needs-you";
  if (b.paused) return "paused";
  if (b.inProgress > 0) return "in-progress";
  return "idle";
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

/** The machine-readable last line every SWIPEDECK message ends with. */
export interface SwipeDeckLine {
  v: 1;
  item: number;
  ask: string | null;
  answers: Array<{ q: number; option: number | null; label: string }>;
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

export function clearDirective(itemNumber: number, summary: string, kind: DirectiveKind = "answer"): string {
  const n = Number.isInteger(itemNumber) && itemNumber > 0 ? itemNumber : 0;
  const safe = safeSummary(summary);
  const lead: Record<DirectiveKind, string> = {
    answer: `これはオーナーからの #${n} に対する正式な回答です。まず最優先で §1 の確認待ち（needs-you）を解除してください（まだ完了していない別の問い・残作業がなければ進行中または完了処理へ）。`,
    comment: `これはオーナーからの #${n} に対するコメント・補足です。まず最優先で §1 の確認待ち（needs-you）を解除して（--status in-progress）内容を確認してください。`,
    clarify: `これはオーナーからの #${n} に対する言い直し依頼です（まだ決定していません）。まず確認待ち（needs-you）を一度解除（--status in-progress）してから、分かりやすく書き直した問いを新しいイベントで出し直してください。`,
  };
  const prefix: Record<DirectiveKind, string> = {
    answer: "SWIPEDECK から回答",
    comment: "SWIPEDECK からコメント",
    clarify: "SWIPEDECK から分からん依頼",
  };
  return [
    "【受信 Bot への最優先手順】",
    lead[kind],
    `1. \`orca bot item show ${n}\` で現在の Version を確認`,
    `2. \`orca bot item set ${n} --expected-version <Version> --status in-progress --comment '${prefix[kind]}: ${safe}'\` でステータスを進行中へ更新`,
  ].join("\n");
}

export function machineLine(line: SwipeDeckLine): string {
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
  return via;
}

export function formatAnswerMessage(
  card: Card,
  answers: Array<{ q: number; choice: ChoiceOption }>,
  via: string,
  note?: string,
  opts: { held?: boolean } = {},
): { subject: string; body: string } {
  const lines: string[] = [];
  for (const { q, choice } of answers) {
    const prompt = card.questions[q]?.prompt || card.question || card.title;
    const answer = choice.kind === "reply" ? choice.label : KIND_ANSWER[choice.kind as keyof typeof KIND_ANSWER] ?? choice.label;
    lines.push(`${prompt} → ${answer}`);
  }
  const n = (note ?? "").trim();
  if (n) lines.push("", `ひとこと: ${n}`);
  const how = howJa(via, answers.length) + (opts.held ? "・押さえて確定" : "");
  lines.push("", `（SWIPEDECK から · ${how}${n ? "＋ひとこと" : ""}）`);
  const summary = answers.map(({ choice }) => choice.label).join(" / ");
  lines.push("", clearDirective(card.itemNumber, summary, "answer"));
  lines.push(
    "",
    machineLine({
      v: 1,
      item: card.itemNumber,
      ask: card.eventId ?? null,
      answers: answers.map(({ q, choice }) => ({ q, option: choice.replyIndex, label: choice.label })),
      via,
      note: n || null,
    }),
  );
  const first = answers[0]?.choice.label ?? "";
  const subject = clip(`SWIPEDECK 回答 #${card.itemNumber}: ${first}`, SUBJECT_MAX);
  return { subject, body: lines.join("\n") + "\n" };
}

export type BuiltDecision = { kind: "send"; subject: string; body: string; via: string; held: boolean };

/**
 * Turns a decision payload into the message for one card (pure; used by LIVE and SANDBOX).
 * - No `answers`: a single swipe on question 0 (any edge with a choice; an empty edge is a wall).
 * - `answers`: tap rows / sequences, all answers in one message.
 * - An irreversible choice (戻せない＋理由) is refused unless the owner held 押さえて確定.
 */
export function buildDecisionMessage(card: Card, p: DecisionPayload, note: string): BuiltDecision {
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
  const held = r.answers.some((a) => needsHold(a.choice));
  if (held && p.confirmIrreversible !== true) {
    throw new DispatchError("hold_required", "an irreversible choice needs 押さえて確定 (confirmIrreversible: true)");
  }
  const via = viaFor(picks);
  const msg = formatAnswerMessage(card, r.answers, via, note, { held });
  return { kind: "send", ...msg, via, held };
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

/** Validated "分からん" request: reason, de-duplicated clean words, trimmed note. */
export interface ClarifyRequest {
  reason: ClarifyReason;
  unknownTerms: string[];
  note: string;
}

export function checkClarify(p: ClarifyPayload): ClarifyRequest {
  if (!CLARIFY_REASONS.includes(p.reason)) throw new DispatchError("bad_reason", `reason must be one of ${CLARIFY_REASONS.join(", ")}`);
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
  if (p.reason === "term" && terms.length === 0 && !note) throw new DispatchError("empty", "pick or type at least one word (or add a note)");
  return { reason: p.reason, unknownTerms: terms, note };
}

/** The "分からん" hand-off: what was unclear, in words, then one machine line (kind: clarify). */
export function formatClarifyMessage(card: Card, r: ClarifyRequest): { subject: string; body: string } {
  const ja = REASON_JA[r.reason];
  const lines = [`オーナーは #${card.itemNumber}「${card.layers.decide || card.question || card.title}」が分かりませんでした。`, "", `分からない理由: ${ja.title}`];
  if (r.unknownTerms.length) lines.push(`分からなかった言葉: ${r.unknownTerms.join("、")}`);
  lines.push(`お願い: ${ja.ask}`);
  if (r.note) lines.push("", `ひとこと: ${r.note}`);
  lines.push("", "（SWIPEDECK から · 分からん）");
  lines.push("", clearDirective(card.itemNumber, `分からん（${ja.title}）`, "clarify"), "");
  lines.push(
    `swipedeck: ${JSON.stringify({ v: 1, item: card.itemNumber, ask: card.eventId ?? null, kind: "clarify", reason: r.reason, unknownTerms: r.unknownTerms, note: r.note || null })}`,
  );
  return { subject: clip(`SWIPEDECK 分からん #${card.itemNumber}: ${ja.title}`, SUBJECT_MAX), body: lines.join("\n") + "\n" };
}

export function formatCommentMessage(card: Card, text: string, chips: string[]): { subject: string; body: string } {
  const subject = clip(`SWIPEDECK コメント #${card.itemNumber}`, SUBJECT_MAX);
  const lines = [`オーナーが SWIPEDECK で #${card.itemNumber}「${card.title}」にコメントしました。`, ""];
  if (chips.length) lines.push(`- クイック指示: ${chips.join(" / ")}`);
  if (text.trim()) lines.push("", text.trim());
  if (card.eventId) lines.push("", `対象の問い: ${card.eventId}`);
  const summary = [...chips, text.trim()].filter(Boolean).join(" ");
  lines.push("", clearDirective(card.itemNumber, summary, "comment"));
  return { subject, body: lines.join("\n") + "\n" };
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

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

export { BOT_NAME_RE, isValidBotName };

/** Bounded parallel map that keeps the input order of results. */
export async function mapBounded<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

/** Max concurrent `orca` CLI calls per queue fetch (per-bot lists, then per-item shows). */
export const QUEUE_CONCURRENCY = 6;

/**
 * Default `--from` sender handle for `orca orchestration send`. A standalone server runs outside
 * an Orca terminal, so Orca cannot infer the sender; this handle identifies SWIPEDECK instead.
 * Override with `SWIPEDECK_ORCA_FROM`.
 */
export const DEFAULT_ORCA_FROM = "swipedeck";
/** Sender handles are plain tokens: no spaces, no leading dash (never parsed as a flag). */
const SENDER_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

/**
 * 二重表示ガード (double-display guard): after an answer is handed off, the bot still has to move the item
 * to in-progress. Until then Orca keeps listing the same ask, so it is hidden for this long.
 * A new ask (different eventId) or the item leaving needs-you releases it earlier.
 */
export const SENT_TTL_MS = 15 * 60_000;

export interface AdapterOptions {
  now?: () => number;
  sentTtlMs?: number;
  /** `--from` sender handle (default: SWIPEDECK_ORCA_FROM, then DEFAULT_ORCA_FROM). */
  from?: string;
}

export class OrcaAdapter {
  private liveBots = new Set<string>();
  private cards = new Map<string, Card>();
  /** card.id -> the ask it answered and until when it stays hidden. */
  private sent = new Map<string, { eventId: string | null; until: number }>();
  private now: () => number;
  readonly sentTtlMs: number;
  /** Sender handle passed as `--from`. Never taken from ORCA_TERMINAL_HANDLE (self-send would be rejected). */
  readonly sender: string;

  constructor(
    private runner: Runner,
    private register: RegisterMedia,
    opts: AdapterOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
    const envTtl = Number(process.env.SWIPEDECK_SENT_TTL_MS);
    this.sentTtlMs = opts.sentTtlMs ?? (Number.isFinite(envTtl) && envTtl >= 0 && process.env.SWIPEDECK_SENT_TTL_MS ? envTtl : SENT_TTL_MS);
    this.sender = (opts.from ?? process.env.SWIPEDECK_ORCA_FROM ?? DEFAULT_ORCA_FROM).trim();
    if (!SENDER_RE.test(this.sender)) throw new Error("invalid SWIPEDECK_ORCA_FROM sender handle");
  }

  /** Remembers that this card's current ask was answered (called after a successful send). */
  markSent(card: Card): void {
    this.sent.set(card.id, { eventId: card.eventId ?? null, until: this.now() + this.sentTtlMs });
  }

  /** True while the card's ask was already answered from SWIPEDECK and the guard is still on. */
  isSuppressed(card: Card): boolean {
    const s = this.sent.get(card.id);
    if (!s) return false;
    if (this.now() >= s.until || (card.eventId ?? null) !== s.eventId) {
      this.sent.delete(card.id);
      return false;
    }
    return true;
  }

  get awaitingBot(): number {
    return this.sent.size;
  }

  private async json<T>(args: string[]): Promise<T> {
    const res = await this.runner(args);
    if (res.code !== 0) throw new Error(`orca ${args.slice(0, 3).join(" ")} exited ${res.code}: ${res.stderr.trim().slice(0, 300)}`);
    return parseJson<T>(res.stdout);
  }

  async fetchBots(): Promise<BotStatus[]> {
    const result = await this.json<{ bots?: RawBot[] }>(["bot", "list", "--json"]);
    const bots: BotStatus[] = [];
    for (const b of result.bots ?? []) {
      if (!b?.name || !isValidBotName(b.name)) continue;
      const s = { paused: b.paused === true, needsYou: 0, inProgress: 0 };
      bots.push({ id: String(b.id ?? b.name), name: b.name, paused: s.paused, chats: Number(b.chats?.count ?? 0), needsYou: 0, inProgress: 0, led: ledFor(s) });
    }
    this.liveBots = new Set(bots.map((b) => b.name));
    return bots;
  }

  /**
   * Every needs-you item of one bot. Follows `nextCursor` until Orca stops returning one;
   * a cursor seen before ends the loop (a cyclic cursor never spins). Items are de-duplicated
   * by number; `counts` come from the first page.
   */
  async fetchBotNeedsYou(botName: string): Promise<RawItemList> {
    const first = await this.json<RawItemList>(["bot", "item", "list", "--bot", botName, "--status", "needs-you", "--json"]);
    const items: RawItem[] = [];
    const numbers = new Set<number>();
    const add = (list: RawItem[] | undefined) => {
      for (const it of list ?? []) {
        const n = Number(it?.number);
        if (Number.isFinite(n)) {
          if (numbers.has(n)) continue;
          numbers.add(n);
        }
        items.push(it);
      }
    };
    add(first.items);
    const seenCursors = new Set<string>();
    let cursor = first.nextCursor;
    while (typeof cursor === "string" && cursor.length > 0 && !seenCursors.has(cursor)) {
      seenCursors.add(cursor);
      const page = await this.json<RawItemList>(["bot", "item", "list", "--bot", botName, "--status", "needs-you", "--cursor", cursor, "--json"]);
      add(page.items);
      cursor = page.nextCursor;
    }
    const out: RawItemList = { items };
    if (first.counts) out.counts = first.counts;
    return out;
  }

  /**
   * One item with its whole event history. Follows `nextCursor` with `--after`, appending events
   * (oldest first) and keeping the newest `item`; a cursor seen before ends the loop.
   */
  async fetchItemWithEvents(itemNumber: number): Promise<RawItemShow> {
    const first = await this.json<RawItemShow>(["bot", "item", "show", String(itemNumber), "--json"]);
    const events: RawEvent[] = [...(first.events ?? [])];
    let item = first.item;
    const seenCursors = new Set<string>();
    let cursor = first.nextCursor;
    while (typeof cursor === "string" && cursor.length > 0 && !seenCursors.has(cursor)) {
      seenCursors.add(cursor);
      const page = await this.json<RawItemShow>(["bot", "item", "show", String(itemNumber), "--after", cursor, "--json"]);
      events.push(...(page.events ?? []));
      if (page.item) item = page.item;
      cursor = page.nextCursor;
    }
    const out: RawItemShow = { events };
    if (item) out.item = item;
    return out;
  }

  async fetchQueue(): Promise<{ bots: BotStatus[]; cards: Card[]; errors: string[]; awaitingBot: number }> {
    const bots = await this.fetchBots();
    const listed = new Set<string>();
    // Stage 1: every bot's needs-you list in parallel (bounded). Results stay in `bots` order.
    const lists = await mapBounded(bots, QUEUE_CONCURRENCY, async (bot) => {
      try {
        return { ok: true as const, list: await this.fetchBotNeedsYou(bot.name) };
      } catch (e) {
        return { ok: false as const, error: `${bot.name}: ${(e as Error).message}` };
      }
    });
    // Stage 2: every item show in parallel (bounded), flattened in (bot order, list order).
    const jobs: Array<{ bot: BotStatus; botIndex: number; it: RawItem; n: number }> = [];
    lists.forEach((res, botIndex) => {
      const bot = bots[botIndex]!;
      if (!res.ok) return;
      const list = res.list;
      bot.needsYou = Number(list.counts?.needs_you ?? list.items?.length ?? 0);
      bot.inProgress = Number(list.counts?.in_progress ?? 0);
      bot.led = ledFor(bot);
      listed.add(bot.name);
      for (const it of list.items ?? []) {
        const n = Number(it.number);
        if (!Number.isInteger(n) || n <= 0) continue;
        jobs.push({ bot, botIndex, it, n });
      }
    });
    const shownItems = await mapBounded(jobs, QUEUE_CONCURRENCY, async ({ bot, it, n }) => {
      try {
        const shown = await this.fetchItemWithEvents(n);
        return { card: mapItemToCard(bot.name, shown.item ?? it, shown.events, this.register), error: null as string | null };
      } catch (e) {
        return { card: mapItemToCard(bot.name, it, [], this.register), error: `${bot.name}#${n}: ${(e as Error).message}` };
      }
    });
    // Deterministic order: per bot (in `bots` order) its list error, or its item errors in list order.
    const all: Card[] = shownItems.map((r) => r.card);
    const errors: string[] = [];
    lists.forEach((res, botIndex) => {
      if (!res.ok) {
        errors.push(res.error);
        return;
      }
      jobs.forEach((job, j) => {
        if (job.botIndex === botIndex && shownItems[j]!.error) errors.push(shownItems[j]!.error!);
      });
    });
    // The guard is released once the bot moved the item out of needs-you (listed, absent).
    const present = new Set(all.map((c) => c.id));
    for (const id of [...this.sent.keys()]) {
      const bot = id.split(":")[1] ?? "";
      if (!present.has(id) && listed.has(bot)) this.sent.delete(id);
    }
    const shown = all.filter((c) => !this.isSuppressed(c));
    this.cards = new Map(shown.map((c) => [c.id, c]));
    return { bots, cards: shown, errors, awaitingBot: this.sent.size };
  }

  /** Validates bot/item against the live allowlist and the server-side card cache. */
  private validate(p: { cardId: string; botName: string; itemNumber: number }): Card {
    if (!isValidBotName(p.botName)) throw new DispatchError("bad_bot", "invalid bot name");
    if (!this.liveBots.has(p.botName)) throw new DispatchError("unknown_bot", "bot is not in the live bot list");
    if (typeof p.itemNumber !== "number" || !Number.isInteger(p.itemNumber) || p.itemNumber <= 0) {
      throw new DispatchError("bad_item", "itemNumber must be a positive integer");
    }
    const card = this.cards.get(p.cardId);
    if (!card || card.botName !== p.botName || card.itemNumber !== p.itemNumber) {
      throw new DispatchError("unknown_card", "card is not in the current queue; refresh first", 409);
    }
    return card;
  }

  private async send(botName: string, itemNumber: number, subject: string, body: string): Promise<void> {
    if (!SENDER_RE.test(this.sender)) throw new DispatchError("bad_sender", "invalid sender handle", 500);
    const dir = await mkdtemp(join(tmpdir(), "swipedeck-"));
    const file = join(dir, "body.md");
    try {
      await writeFile(file, body, { mode: 0o600 });
      await chmod(file, 0o600);
      const res = await this.runner([
        "orchestration", "send",
        "--from", this.sender,
        "--to", `bot:${botName}`,
        "--item", String(itemNumber),
        "--type", "handoff",
        "--subject", subject,
        "--body-file", file,
      ]);
      if (res.code !== 0) throw new DispatchError("orca_failed", `orca send failed: ${res.stderr.trim().slice(0, 300)}`, 502);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async dispatchDecision(p: DecisionPayload, runMode: RunMode): Promise<DispatchResult> {
    const note = checkDecisionShape(p);
    if (runMode === "sandbox" || p.mode !== "live") {
      return { ok: true, sent: false, sandbox: true, message: "SANDBOX: 送信はシミュレーションのみ" };
    }
    if (p.confirmLive !== true) throw new DispatchError("confirm_live", "LIVE dispatch needs confirmLive: true");
    const card = this.validate(p);
    const built = buildDecisionMessage(card, p, note);
    await this.send(card.botName, card.itemNumber, built.subject, built.body);
    this.markSent(card);
    this.cards.delete(card.id);
    return { ok: true, sent: true, sandbox: false, message: `bot:${card.botName} #${card.itemNumber} へ送信しました` };
  }

  /** LIVE "分からん": sends the hand-off and guards the card. The caller updates the lexicon. */
  async dispatchClarify(p: ClarifyPayload, runMode: RunMode): Promise<DispatchResult & { request: ClarifyRequest; card?: Card }> {
    const request = checkClarify(p);
    if (runMode === "sandbox" || p.mode !== "live") {
      return { ok: true, sent: false, sandbox: true, message: "SANDBOX: 言い直しの依頼はシミュレーションのみ", request };
    }
    if (p.confirmLive !== true) throw new DispatchError("confirm_live", "LIVE dispatch needs confirmLive: true");
    const card = this.validate(p);
    const msg = formatClarifyMessage(card, request);
    await this.send(card.botName, card.itemNumber, msg.subject, msg.body);
    this.markSent(card);
    this.cards.delete(card.id);
    return { ok: true, sent: true, sandbox: false, message: `bot:${card.botName} #${card.itemNumber} へ言い直しを頼みました`, request, card };
  }

  async dispatchComment(p: CommentPayload, runMode: RunMode): Promise<DispatchResult> {
    const text = typeof p.text === "string" ? p.text : "";
    const chips = Array.isArray(p.chips) ? p.chips.filter((c): c is string => typeof c === "string").map((c) => c.slice(0, 60)).slice(0, 12) : [];
    if (!text.trim() && chips.length === 0) throw new DispatchError("empty", "comment is empty");
    if (text.length > COMMENT_MAX) throw new DispatchError("too_long", `comment exceeds ${COMMENT_MAX} chars`);
    if (runMode === "sandbox" || p.mode !== "live") {
      return { ok: true, sent: false, sandbox: true, message: "SANDBOX: コメント送信はシミュレーションのみ" };
    }
    if (p.confirmLive !== true) throw new DispatchError("confirm_live", "LIVE dispatch needs confirmLive: true");
    const card = this.validate(p);
    const msg = formatCommentMessage(card, text, chips);
    await this.send(card.botName, card.itemNumber, msg.subject, msg.body);
    this.markSent(card);
    this.cards.delete(card.id);
    return { ok: true, sent: true, sandbox: false, message: `bot:${card.botName} #${card.itemNumber} へコメントを送信しました` };
  }
}
