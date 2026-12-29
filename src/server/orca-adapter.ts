// Real Orca CLI bridge.
// Every call goes through `Bun.spawn([orcaBin, ...args])` — an argv array, never a shell string.

import { envValue, orcaSubjectBrand } from "./brand-env";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { escalate, executeAction, planComment, runBounded, type ActionResult, type ActionRunners, type PlannedResult } from "./actions";
import { buildQuestionCard, findPendingAsk, type RawAsk, type RawAskEvent, type RawAskOption } from "./ask";
import { latestActivityAt } from "../shared/agent-liveness";
import { sanitizeHttpUrl } from "../shared/links";
import { BOT_NAME_RE, isValidBotName } from "../shared/bot-name";
import { MEDIA_TYPES } from "./security";
import { chatMarksOf, composeBotActivity, parseWorktreePsActivity, type ParsedBotActivity, type RawBotWorkItem, type RawWorktreePsRow } from "./rail-motion";
import { cleanActiveWorkText } from "./summary";
import type { OrcaPendingCard, OrcaPendingSnapshot } from "./notify/hub";
import type { FingerprintOptions } from "./providers/types";
import {
  applyAskToCard,
  buildDecisionMessage,
  checkClarify,
  checkComment,
  checkDecisionShape,
  cloneMap,
  DispatchError,
  FIXED_CHOICES,
  formatClarifyMessage,
  formatCommentMessage,
  resolveQuestionContext,
  guessAspect,
  mediaKind,
  type ClarifyRequest,
} from "./card-core";
import type { ResolvedChatAttachment } from "./chat-attachments";
import { formatGateBounceMessage, orcaGateInput, type QuestionGate } from "./question-gate";
import type { GateAttachment, GateFinding, GateInput } from "../shared/question-gate";
import { COMPARE_KEYS } from "../shared/types";
import type { BotStatus, Card, CardLink, ChoiceMap, ChoiceOption, ClarifyPayload, CommentPayload, CompareFields, DecisionPayload, DispatchResult, MediaAsset, ResolutionHandling, RunMode, SummaryActiveWork } from "../shared/types";

// Re-exported so existing imports from "./orca-adapter" keep working after the pure helpers moved to card-core.ts.
export {
  applyAskToCard,
  buildDecisionMessage,
  checkClarify,
  checkComment,
  checkDecisionShape,
  clearDirective,
  COMMENT_MAX,
  DIRECTIVE_SUMMARY_MAX,
  DispatchError,
  FIXED_CHOICES,
  formatAnswerMessage,
  formatClarifyMessage,
  formatCommentMessage,
  resolveQuestionContext,
  formatDecisionMessage,
  machineLine,
  mediaKind,
  OPEN_CHOICES,
  SUBJECT_MAX,
  type BuiltDecision,
  type ClarifyRequest,
  type DirectiveKind,
  type SwipeDeckLine,
} from "./card-core";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  /** true when the runner killed the command at its timeout (it may still have done its work). */
  timedOut?: boolean;
  /** true when the answer was larger than the runner accepts and was dropped. */
  overflow?: boolean;
}

/** Runs the Orca CLI with an argv array. Injected so tests never touch the real CLI. */
export type Runner = (args: string[]) => Promise<RunResult>;

/** Orca did not answer in time. */
class OrcaTimeoutError extends Error {}

/** Per-command timeout for the Orca CLI. Orca answers locally; 20s covers a cold start. */
export const ORCA_TIMEOUT_MS = 20_000;

export function resolveOrcaBin(): string {
  const env = envValue("ORCA_BIN");
  if (env) return env;
  return Bun.which("orca") ?? "/Applications/Orca.app/Contents/Resources/bin/orca";
}

/**
 * The largest answer accepted from the Orca CLI. `worktree ps` has no option to leave fields out and is not
 * paged: 150 workspaces with 328 agents were 863 KB (5.8 KB each, the largest 95 KB), 82% of the 1 MiB it
 * used to have. The next largest were `bot work list` (309 KB) and `bot item list` (191 KB for 8 items).
 * 8 MiB holds about 1,450 such workspaces, ten times as many.
 */
export const ORCA_MAX_BYTES = 8 * 1024 * 1024;
/** The same command's oversized answer is logged this often at most (the poller asks every 10 s). */
const OVERFLOW_LOG_MS = 60 * 60_000;

export function bunRunner(
  orcaBin: string,
  timeoutMs = ORCA_TIMEOUT_MS,
  opts: { log?: (msg: string) => void; maxBytes?: number } = {},
): Runner {
  const maxBytes = opts.maxBytes ?? ORCA_MAX_BYTES;
  const logged = new Map<string, number>();
  return async (args) => {
    const res = await runBounded([orcaBin, ...args], timeoutMs, maxBytes);
    if (!res.overflow) return res;
    // Two words name the command; what follows may be an id or the owner's text.
    const command = args.slice(0, 2).join(" ");
    const stderr = `answer over ${maxBytes} bytes was dropped`;
    const last = logged.get(command);
    if (last === undefined || Date.now() - last >= OVERFLOW_LOG_MS) {
      logged.set(command, Date.now());
      opts.log?.(`[orca] ${command}: ${stderr}`);
    }
    return { ...res, stderr };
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
  chats?: { count?: number; lastActivityAt?: number };
}

export interface RawReply extends CompareFields {
  action?: RawAskOption["action"];
  label?: string;
  detail?: string;
  recommended?: boolean;
}

export interface RawDecision {
  question?: string;
  replies?: RawReply[];
  /** Orca `item.question.decisions[i].multi` (pick several in one reply). */
  multi?: boolean;
}

export interface RawItem {
  version?: number;
  updatedAt?: number | string;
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
  /** Newest event id on the item, when `bot item list --json` reports it (fingerprint only). */
  lastEventId?: string | null;
}

export interface RawEvent extends RawAskEvent {
  /** Who wrote the event: `owner` comments end a bot's turn. */
  actor?: { kind?: string; botId?: string; chatId?: string };
  data?: RawAskEvent["data"] & {
    images?: Array<{ path?: string; name?: string; bytes?: number; mime?: string }>;
    files?: Array<{ path?: string; name?: string; bytes?: number; mime?: string }>;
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

function legacyQuestion(d: RawDecision): { prompt: string; options: RawAskOption[]; recommended?: number; multi?: boolean } {
  const replies = d.replies ?? [];
  const rec = replies.findIndex((r) => r?.recommended === true);
  return {
    prompt: String(d.question ?? ""),
    options: replies.map((r) => ({
      ...(r?.label !== undefined ? { label: r.label } : {}),
      ...(r?.action !== undefined ? { action: r.action } : {}),
      ...(r?.detail !== undefined ? { detail: r.detail } : {}),
      ...Object.fromEntries(COMPARE_KEYS.flatMap((k) => (typeof r?.[k] === "string" ? [[k, r[k]]] : []))),
    })),
    ...(rec >= 0 ? { recommended: rec } : {}),
    ...(d.multi === true ? { multi: true } : {}),
  };
}

/** Legacy `item.question` in the ask shape, so both go through the same mapping. */
function legacyAsk(q: NonNullable<RawItem["question"]>): RawAsk | null {
  const ds = (q.decisions ?? []).filter((d) => (d.replies ?? []).length > 0);
  if (ds.length === 0) return null;
  return { context: String(q.text ?? ""), questions: ds.map(legacyQuestion) };
}

export type RegisterMedia = (path: string, name: string) => { id: string; mime: string; size: number } | null;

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
        aspect: guessAspect(name, entry.mime),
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

export function chatReference(bot: string, chatId: string): string {
  return createHash("sha256").update(JSON.stringify([bot, chatId])).digest("hex").slice(0, 32);
}

/** True when anything was attached to the current turn, including files the media policy refuses. */
export function turnHasAttachment(events: RawEvent[] | undefined, targetEventId: string): boolean {
  const list = events ?? [];
  const askIdx = list.findIndex((ev) => ev.id === targetEventId);
  if (askIdx < 0) return false;
  for (let i = askIdx; i >= 0; i--) {
    const ev = list[i]!;
    if (i < askIdx && isCycleBoundary(ev)) break;
    if ((ev.data?.images?.length ?? 0) > 0 || (ev.data?.files?.length ?? 0) > 0 || extractInlineMediaPaths(ev).length > 0) return true;
  }
  return false;
}

/**
 * What came attached to the event the card takes its media from: the ask, else the nearest earlier event
 * of the same turn that has something attached. Unlike the card's media, unsupported types are included.
 */
export function askAttachments(events: RawEvent[] | undefined, targetEventId: string): GateAttachment[] {
  const list = events ?? [];
  const askIdx = list.findIndex((ev) => ev.id === targetEventId);
  for (let i = askIdx; i >= 0; i--) {
    const ev = list[i]!;
    if (i < askIdx && isCycleBoundary(ev)) break;
    const inline = [ev.data?.ask?.context, ev.data?.text].flatMap((text) =>
      typeof text === "string" && text.includes('@"') ? [...text.matchAll(new RegExp(INLINE_MEDIA_SOURCE, "gm"))].map((m) => ({ path: m[1]! })) : []);
    const found = [...(ev.data?.images ?? []), ...(ev.data?.files ?? []), ...inline].filter((f): f is GateAttachment => typeof f?.path === "string" && f.path !== "");
    if (found.length) return found;
  }
  return [];
}

/** What the question gate needs to know about a pending ask (null: nothing to judge). */
interface GateProbe {
  ask: string;
  askedAt: number | undefined;
  input: () => GateInput;
}

function gateProbe(card: Card, events: RawEvent[], legacy?: RawItem["question"]): GateProbe | null {
  const pending = findPendingAsk(events);
  const hasAskEvents = events.some((ev) => Array.isArray(ev.data?.ask?.questions) && ev.data!.ask!.questions.length > 0);
  // An older Orca keeps the open question on the item itself. Like the answer path, it counts only without
  // ask events, and only while its own event is in the history and no later comment answered it.
  const old = !hasAskEvents && legacy?.eventId && events.some((ev) => ev.id === legacy.eventId) && !events.some((ev) => ev.data?.answers === legacy.eventId)
    ? legacyAsk(legacy)
    : null;
  const eventId = pending?.eventId ?? (old ? legacy!.eventId! : undefined);
  if (!eventId || eventId !== card.eventId) return null;
  const ask = pending?.ask ?? old!;
  const questions = ask.questions ?? [];
  const eventText = pending ? pending.text : events.find((ev) => ev.id === eventId)?.data?.text;
  return {
    ask: eventId,
    askedAt: events.find((ev) => ev.id === eventId)?.at,
    input: () => orcaGateInput(card, questions.slice(0, 8), [ask.context ?? "", eventText ?? ""], turnHasAttachment(events, eventId), askAttachments(events, eventId)),
  };
}

/** Whether Orca's status of an item still waits for the owner. Absent (an older Orca): it is taken to. */
function waitsOnOwner(status: unknown): boolean {
  return typeof status !== "string" || !status.trim() || /^needs[-_]you$/.test(status.trim());
}

/**
 * Whether the item left needs-you, or was given the ask `asked`, after the event `seen` ("" = after a
 * history that was still empty). False when the history does not say.
 */
function askedAgain(events: readonly RawEvent[], seen: string | undefined, asked: string | undefined): boolean {
  if (seen === undefined) return false;
  const at = events.findIndex((ev) => ev.id === seen);
  if (seen && at < 0) return false;
  return events.slice(at + 1).some((ev) =>
    (asked !== undefined && ev.id === asked) || (ev.kind === "status" && /^needs[-_]you$/.test(String(ev.data?.from ?? ""))));
}

const loadedVersion = new WeakMap<Card, number>();
export function mapItemToCard(botName: string, item: RawItem, events: RawEvent[] | undefined, register: RegisterMedia): Card {
  const number = Number(item.number);
  // A bot that received a SWIPEDECK answer moves the item to in-progress; Orca never marks
  // that ask answered (no data.answers), so only a needs-you item can have a pending ask.
  const open = waitsOnOwner(item.status);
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
  applyAskToCard(card, ask, media.length > 0, resolvedOriginal, shown);
  if (typeof item.version === "number") loadedVersion.set(card, item.version);
  const eventId = pending?.eventId ?? legacy?.eventId;
  if (eventId) card.eventId = eventId;
  // Side-chat source pill: only for a real non-home chat with a title (control chars stripped, bounded).
  const chatKind = typeof item.chat?.kind === "string" ? item.chat.kind.trim() : "";
  const chatTitle = typeof item.chat?.title === "string" ? item.chat.title.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim().slice(0, 120) : "";
  if (typeof item.chat?.id === "string" && item.chat.id) card.chatRef = chatReference(botName, item.chat.id);
  if (chatKind && chatKind !== "home" && chatTitle) {
    card.chatTitle = chatTitle;
    card.chatKind = chatKind.slice(0, 32);
  }
  return card;
}

export function ledFor(b: { paused: boolean; needsYou: number; inProgress: number; selfWorking?: boolean; workerCount?: number }): BotStatus["led"] {
  if (b.needsYou > 0) return "needs-you";
  if (b.paused) return "paused";
  if (b.inProgress > 0 || b.selfWorking === true || (typeof b.workerCount === "number" && b.workerCount > 0)) return "in-progress";
  return "idle";
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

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
export const DEFAULT_ORCA_FROM = "swipeduck";
/** Sender handles are plain tokens: no spaces, no leading dash (never parsed as a flag). */
const SENDER_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

/**
 * 二重表示ガード (double-display guard): after an answer is handed off, the bot still has to move the item
 * to in-progress. Until then Orca keeps listing the same ask, so it is hidden for this long.
 * A new ask (both have an eventId, and it is another one) or the item leaving needs-you releases it earlier.
 */
export const SENT_TTL_MS = 15 * 60_000;

/** TTL cache window for read-only active work polling (`GET /api/summary`). */
export const ACTIVE_WORK_TTL_MS = 12_000;

/**
 * How long one read of the fleet may answer requests that a poll itself caused (#568), counted from the
 * moment that read began. Reading 13 bots takes about 1 s; a page asks 350 ms after the event and a summary
 * at once, and a phone on a slow line adds about 1 s, so 5 s covers them. It is half the poll interval
 * (SSE_POLL_MS): a later change is found by the next poll, exactly when it was found before.
 */
export const FLEET_REUSE_MS = 5_000;

/** After an Orca that refuses two statuses in one list, how long the lists are asked for one by one. */
const SPLIT_LISTS_MS = 10 * 60_000;

/** Short TTL cache window for `orca bot list --json` (in-flight deduped, invalidated on change/error). */
export const BOTS_TTL_MS = 8_000;

export interface AdapterOptions {
  actionRunners?: ActionRunners;
  now?: () => number;
  sentTtlMs?: number;
  activeWorkTtlMs?: number;
  botsTtlMs?: number;
  /** `--from` sender handle (default: SWIPEDECK_ORCA_FROM, then DEFAULT_ORCA_FROM). */
  from?: string;
  /** Holds incomplete questions back and hands them back to their bot. Absent: every question is shown. */
  gate?: QuestionGate;
}

interface ObservedActivity {
  id: string;
  chatAt?: number;
  itemAt?: number;
}

function cloneBotStatus(bot: BotStatus): BotStatus {
  return {
    ...bot,
    workers: bot.workers ? bot.workers.map((w) => ({ ...w })) : [],
  };
}

function botsSignature(bots: readonly BotStatus[]): string {
  return JSON.stringify(bots.map((b) => [b.id, b.name, b.paused]));
}

/** What is open with one bot: its needs-you list, and the items being worked on. */
interface BotOpenItems {
  needsYou: RawItemList;
  inProgress: RawItem[];
}

export interface OrcaQueue {
  bots: BotStatus[];
  cards: Card[];
  errors: string[];
  awaitingBot: number;
}

/** One complete read of the fleet by the poller. Kept only while nothing was answered since it began. */
interface FleetRead {
  /** When it began: nothing in it is older than this. */
  at: number;
  /** `readOrder` when it began and when it ended. */
  began: number;
  order: number;
  bots: BotStatus[];
  open: BotOpenItems[];
  ps: Map<string, ParsedBotActivity>;
}

/** An ask answered from here, hidden until the bot is seen to have taken it up. */
interface SentAsk {
  eventId: string | null;
  until: number;
  /** The epoch it was answered in: a read that began in it (or before) says nothing about what came after. */
  epoch: number;
  /** The newest event of the item when it was answered ("" = none yet); undefined when not known. */
  seen: string | undefined;
  /** The item was seen out of needs-you since: once it is back there, it asks something new. */
  left?: boolean;
  /** Settled by an action on this server: no bot is expected to take it up. */
  settled?: boolean;
}

type PendingObserver = (snapshot: OrcaPendingSnapshot) => void;
/** Per item: the revision (lastEventId) a history lookup was made for and the pending ask it found. */
type PendingHistoryKey = { revision: string; card: OrcaPendingCard | null };

export class OrcaAdapter {
  private pendingObserver?: PendingObserver;
  private pendingHistory = new Map<string, PendingHistoryKey>();

  /**
   * Notification hub observer (#411): receives, on every fingerprint poll, each bot's pending asks
   * (ids, owner name and item title only; never message text or media). Unset = no extra work.
   */
  get onPendingCards(): PendingObserver | undefined {
    return this.pendingObserver;
  }
  set onPendingCards(value: PendingObserver | undefined) {
    this.pendingObserver = value;
    this.pendingHistory.clear();
  }
  private liveBots = new Set<string>();
  // Retain observations across route invalidations only while the same bot identity exists.
  private observedActivity = new Map<string, ObservedActivity>();

  noteChatActivity(name: string, id: string, at: number): void {
    const bot = this.observedActivity.get(name);
    if (bot?.id === id) bot.chatAt = latestActivityAt(bot.chatAt, at);
  }

  lastOrcaActivity(name: string, id?: string): number | undefined {
    const bot = this.observedActivity.get(name);
    return id === undefined || bot?.id === id ? latestActivityAt(bot?.chatAt, bot?.itemAt) : undefined;
  }

  lastChatActivity(name: string, id: string): number | undefined {
    const bot = this.observedActivity.get(name);
    return bot?.id === id ? bot.chatAt : undefined;
  }

  /** Per open chat (Orca session id): its state and last update in the newest fleet probe. */
  private chatMarks: ReadonlyMap<string, string> = new Map();

  /** Changes whenever Orca reports news in this chat; undefined when the last fleet probe did not list it. */
  chatMark(chatId: string): string | undefined {
    return this.chatMarks.get(chatId);
  }

  /**
   * Bumped whenever something is answered from here: when the send starts (`claim`) and again when it ends,
   * however it ends (`release`). A read that began before belongs to an older epoch: it never answers a
   * later request.
   */
  private epoch = 0;
  /** Counts read starts and ends, so "began after that one had ended" can be told. */
  private readOrder = 0;
  /** `readOrder` when a queue read of its own (not from a poll) last began or ended, also a failed one. */
  private asked = 0;
  private fleet: FleetRead | null = null;
  /** The newest queue read and how new it is (`order`), for requests that may share it. */
  private sharedQueue: { order: number; at: number; result: Promise<OrcaQueue | null> } | null = null;
  private splitListsUntil = 0;

  /** Forgets every read that could still answer another request: the next one asks Orca. */
  forgetReads(): void {
    this.epoch++;
    this.fleet = null;
    this.sharedQueue = null;
  }

  /** Queue reads started / applied: an older read that finishes late never overwrites a newer cache. */
  private queueStarted = 0;
  private queueApplied = 0;
  private cards = new Map<string, Card>();
  /** Card ids with a LIVE send in flight: a second answer to the same card is refused (409). */
  private readonly inflight = new Set<string>();
  private readonly actionRunners: ActionRunners;
  // A successful local action does not start a bot/watch or age out with the handoff TTL.
  private readonly completed = new Map<string, string>();
  private readonly undelivered = new Map<string, { event?: string; result: ActionResult }>();
  /** After a restart: an action that ran at `at`, before anything this server has read. */
  restoreAction(cardId: string, eventId: string, at: number): void { this.settle(cardId, eventId, at, -1); }
  /** That ask stays hidden for good. The item without any ask id stays hidden as after a send. */
  private settle(cardId: string, eventId: string, at: number, epoch: number, seen?: string): void {
    this.completed.set(cardId, eventId);
    if (eventId) this.sent.set(cardId, { eventId, until: at + this.sentTtlMs, epoch, seen, settled: true });
  }
  /** card.id -> the ask it answered and until when it stays hidden. */
  private sent = new Map<string, SentAsk>();
  /**
   * Told after an answer (decision, multi-select, comment, 分からん) was handed to a bot, also when the
   * hand-off may have gone through (`send_unknown`): the bot's report comes back in its chat.
   */
  onAnswerSent?: (card: Card, meta?: { handling?: ResolutionHandling; payloadBytes?: number }) => void;
  /**
   * Awaited right before an answer is handed to a bot (after the live check), so the bot's chats can
   * be looked at as they were before it. Must settle quickly and never throw (see `beforeAnswer`).
   */
  beforeAnswerSend?: (card: Card) => Promise<void>;
  private activeWorkCache: {
    signature: string;
    result: Promise<SummaryActiveWork[]>;
    expiresAt: number;
  } | null = null;
  private activitySignature: string | null = null;
  private botsCache: { bots: BotStatus[]; signature: string; expiresAt: number } | null = null;
  private botsInFlight: { gen: number; promise: Promise<BotStatus[]> } | null = null;
  private botsCacheGen = 0;
  private readonly botsInvalidationListeners = new Set<() => void>();
  private now: () => number;
  readonly sentTtlMs: number;
  readonly activeWorkTtlMs: number;
  readonly botsTtlMs: number;
  /** Sender handle passed as `--from`. Never taken from ORCA_TERMINAL_HANDLE (self-send would be rejected). */
  readonly sender: string;
  private readonly gate: QuestionGate | undefined;
  /** Bounce hand-offs still in flight (see `gateSettled`). */
  private readonly gateSends = new Set<Promise<void>>();
  /** Ask ids a notification poll already asked the gate about (so an unjudgeable ask costs one queue read). */
  private gateProbed = new Set<string>();

  constructor(
    private runner: Runner,
    private register: RegisterMedia,
    opts: AdapterOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.gate = opts.gate;
    this.actionRunners = opts.actionRunners ?? { orca: runner };
    const envTtl = Number(envValue("SENT_TTL_MS"));
    this.sentTtlMs = opts.sentTtlMs ?? (Number.isFinite(envTtl) && envTtl >= 0 && envValue("SENT_TTL_MS") ? envTtl : SENT_TTL_MS);
    this.activeWorkTtlMs = opts.activeWorkTtlMs ?? ACTIVE_WORK_TTL_MS;
    this.botsTtlMs = Math.max(0, opts.botsTtlMs ?? BOTS_TTL_MS);
    this.sender = (opts.from ?? envValue("ORCA_FROM") ?? DEFAULT_ORCA_FROM).trim();
    if (!SENDER_RE.test(this.sender)) throw new Error("invalid SWIPEDUCK_ORCA_FROM sender handle");
  }

  /** Subscribes to bot-list/queue cache invalidations (used by OrcaChats to evict stale routes). */
  onBotsInvalidated(listener: () => void): () => void {
    this.botsInvalidationListeners.add(listener);
    return () => {
      this.botsInvalidationListeners.delete(listener);
    };
  }

  private notifyBotsInvalidated(): void {
    for (const listener of this.botsInvalidationListeners) {
      try {
        listener();
      } catch {
        /* listener isolation */
      }
    }
  }

  /** Immediately drops cached bot list and notifies dependent caches. */
  invalidateBotsCache(): void {
    this.forgetReads();
    this.botsCacheGen++;
    this.botsCache = null;
    this.botsInFlight = null;
    this.activeWorkCache = null;
    this.notifyBotsInvalidated();
  }

  /** Synchronous non-blocking read of fresh cached bots (null on miss or expiry). */
  peekCachedBots(): BotStatus[] | null {
    if (this.botsTtlMs <= 0 || !this.botsCache) return null;
    if (this.now() >= this.botsCache.expiresAt) {
      this.botsCache = null;
      return null;
    }
    return this.botsCache.bots.map(cloneBotStatus);
  }

  /** Remembers that this card's current ask was answered (called after a successful send). */
  markSent(card: Card, seen?: string): void {
    this.sent.set(card.id, { eventId: card.eventId ?? null, until: this.now() + this.sentTtlMs, epoch: this.epoch, seen });
  }

  /** Restores a recent sent guard after server restart while still inside SENT_TTL_MS. */
  restoreSent(cardId: string, eventId: string, answeredAt: number): void {
    if (!eventId || !Number.isFinite(answeredAt)) return;
    const until = answeredAt + this.sentTtlMs;
    if (this.now() >= until) return;
    const prev = this.sent.get(cardId);
    if (!prev || until > prev.until) this.sent.set(cardId, { eventId, until, epoch: -1, seen: undefined });
  }

  /**
   * True while the card's ask was already answered from SWIPEDECK and the guard is still on. Only another ask
   * id is a new ask: a card without one may be the answered item, half way out of needs-you or unreadable.
   */
  isSuppressed(card: Card): boolean {
    if (this.completed.get(card.id) === (card.eventId ?? "")) return true;
    const s = this.sent.get(card.id);
    if (!s) return false;
    if (this.now() >= s.until || (card.eventId && s.eventId && card.eventId !== s.eventId)) {
      this.sent.delete(card.id);
      return false;
    }
    return true;
  }

  /** Answers whose bot has not been seen to take the item up yet. */
  get awaitingBot(): number {
    let n = 0;
    for (const s of this.sent.values()) if (!s.left && !s.settled) n++;
    return n;
  }

  private async json<T>(args: string[]): Promise<T> {
    const res = await this.runner(args);
    if (res.code !== 0) {
      const message = `orca ${args.slice(0, 3).join(" ")} exited ${res.code}: ${res.stderr.trim().slice(0, 300)}`;
      throw res.timedOut ? new OrcaTimeoutError(message) : new Error(message);
    }
    return parseJson<T>(res.stdout);
  }

  async fetchBots(opts: { bypassCache?: boolean; includeWork?: boolean } = {}): Promise<BotStatus[]> {
    const bots = await this.fetchBotList(opts.bypassCache === true);
    // Route resolution only needs identities. Avoid a fleet probe for a single chat read.
    if (opts.includeWork) await this.includeActiveWork(bots);
    return bots;
  }

  private async fetchBotList(bypass: boolean): Promise<BotStatus[]> {
    if (!bypass && this.botsTtlMs > 0 && this.botsCache && this.now() < this.botsCache.expiresAt) {
      return this.botsCache.bots.map(cloneBotStatus);
    }
    const startGen = this.botsCacheGen;
    if (!bypass && this.botsInFlight && this.botsInFlight.gen === startGen) {
      return (await this.botsInFlight.promise).map(cloneBotStatus);
    }
    const promise = (async (): Promise<BotStatus[]> => {
      const result = await this.json<{ bots?: RawBot[] }>(["bot", "list", "--json"]);
      const bots: BotStatus[] = [];
      const activity = new Map<string, ObservedActivity>();
      for (const b of result.bots ?? []) {
        if (!b?.name || !isValidBotName(b.name)) continue;
        const s = { paused: b.paused === true, needsYou: 0, inProgress: 0 };
        const id = String(b.id ?? b.name);
        const prev = this.observedActivity.get(b.name);
        activity.set(b.name, {
          id, chatAt: latestActivityAt(prev?.id === id ? prev.chatAt : undefined, b.chats?.lastActivityAt),
          itemAt: prev?.id === id ? prev.itemAt : undefined,
        });
        bots.push({
          id,
          name: b.name,
          paused: s.paused,
          chats: Number(b.chats?.count ?? 0),
          needsYou: 0,
          inProgress: 0,
          led: ledFor(s),
          selfWorking: false,
          workerCount: 0,
          workers: [],
        });
      }
      this.liveBots = new Set(bots.map((b) => b.name));
      if (startGen === this.botsCacheGen) {
        this.observedActivity = activity;
        const sig = botsSignature(bots);
        const prevSig = this.botsCache?.signature ?? null;
        if (this.activeWorkCache?.signature !== sig) this.activeWorkCache = null;
        if (this.botsTtlMs > 0) {
          this.botsCache = { bots: bots.map(cloneBotStatus), signature: sig, expiresAt: this.now() + this.botsTtlMs };
        } else {
          this.botsCache = null;
        }
        if (prevSig !== null && prevSig !== sig) {
          this.notifyBotsInvalidated();
        }
      }
      return bots;
    })().catch((err) => {
      if (startGen === this.botsCacheGen) {
        this.botsCache = null;
        this.notifyBotsInvalidated();
      }
      throw err;
    }).finally(() => {
      if (this.botsInFlight?.promise === promise) this.botsInFlight = null;
    });
    if (startGen === this.botsCacheGen) {
      this.botsInFlight = { gen: startGen, promise };
    }
    return (await promise).map(cloneBotStatus);
  }

  /**
   * Read-only single-call fleet probe (`orca worktree ps --json`).
   * Returns `null` when unsupported, errored, timed out, or missing a `worktrees` array.
   */
  private async fetchWorktreePsSafe(): Promise<Map<string, ParsedBotActivity> | null> {
    try {
      const res = await this.json<{ worktrees?: RawWorktreePsRow[] }>(["worktree", "ps", "--json"]);
      if (!Array.isArray(res?.worktrees)) return null;
      this.chatMarks = chatMarksOf(res.worktrees);
      return parseWorktreePsActivity(res.worktrees);
    } catch {
      return null;
    }
  }

  /**
   * Read-only per-bot worker list (`orca bot work list --bot <name> --json`).
   * Returns `null` when unsupported, errored, timed out, or missing an `items` array.
   */
  private async fetchBotWorkListSafe(botName: string): Promise<RawBotWorkItem[] | null> {
    try {
      const res = await this.json<{ items?: RawBotWorkItem[] }>(["bot", "work", "list", "--bot", botName, "--json"]);
      if (!Array.isArray(res?.items)) return null;
      return res.items;
    } catch {
      return null;
    }
  }

  private applyBotActivity(
    bot: BotStatus,
    psMap: Map<string, ParsedBotActivity> | null,
    workItems: RawBotWorkItem[] | null,
  ): void {
    if (bot.paused) {
      bot.selfWorking = false;
      bot.workerCount = 0;
      bot.workers = [];
      bot.led = ledFor(bot);
      return;
    }
    if (psMap !== null || workItems !== null) {
      const activity = composeBotActivity(psMap?.get(bot.name), workItems, false);
      bot.selfWorking = activity.selfWorking;
      bot.workerCount = activity.workerCount;
      bot.workers = activity.workers;
      bot.led = ledFor(bot);
      return;
    }
    // Orca activity probes unavailable: keep backward compatibility with `inProgress` while
    // ensuring safe empty defaults when idle (never crashes or delays polling).
    bot.workerCount = 0;
    bot.workers = [];
    if (bot.inProgress > 0) delete bot.selfWorking;
    else bot.selfWorking = false;
    bot.led = ledFor(bot);
  }

  /**
   * Every needs-you item of one bot. Follows `nextCursor` until Orca stops returning one;
   * a cursor seen before ends the loop (a cyclic cursor never spins). Items are de-duplicated
   * by number; `counts` come from the first page.
   */
  async fetchBotNeedsYou(botName: string, status = "needs-you"): Promise<RawItemList> {
    const first = await this.json<RawItemList>(["bot", "item", "list", "--bot", botName, "--status", status, "--json"]);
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
      const page = await this.json<RawItemList>(["bot", "item", "list", "--bot", botName, "--status", status, "--cursor", cursor, "--json"]);
      add(page.items);
      cursor = page.nextCursor;
    }
    const out: RawItemList = { items };
    if (first.counts) out.counts = first.counts;
    return out;
  }

  /**
   * The needs-you and in-progress items of one bot in one call. An Orca that refuses two statuses in one
   * list is asked for each, as before.
   */
  private async fetchBotOpenItems(botName: string): Promise<BotOpenItems> {
    let failure: unknown;
    if (this.now() >= this.splitListsUntil) {
      try {
        const both = await this.fetchBotNeedsYou(botName, "needs-you,in-progress");
        const working = (it: RawItem) => it?.status === "in-progress" || it?.status === "in_progress";
        const needsYou: RawItemList = { items: (both.items ?? []).filter((it) => !working(it)) };
        if (both.counts) needsYou.counts = both.counts;
        return { needsYou, inProgress: (both.items ?? []).filter(working) };
      } catch (e) {
        // Asking a CLI that hung once more would only double the wait.
        if (e instanceof OrcaTimeoutError) throw e;
        failure = e;
      }
    }
    const needsYou = await this.fetchBotNeedsYou(botName);
    if (failure) this.splitListsUntil = this.now() + SPLIT_LISTS_MS;
    return { needsYou, inProgress: await this.fetchBotInProgress(botName) };
  }

  /** First page of the items a bot is working on; empty when Orca cannot say. */
  private async fetchBotInProgress(botName: string): Promise<RawItem[]> {
    try {
      const list = await this.json<RawItemList>(["bot", "item", "list", "--bot", botName, "--status", "in-progress", "--json"]);
      return list.items ?? [];
    } catch {
      return [];
    }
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

  /**
   * The owner's cards, read from Orca now. `reuse` is for a request that a poll caused, never for one the
   * owner made: it may be answered from that poll, or from a queue read since, for FLEET_REUSE_MS and only
   * while nothing was answered from here meanwhile. It never goes back behind what a later read has shown.
   */
  async fetchQueue(opts: { reuse?: boolean } = {}): Promise<OrcaQueue> {
    const epoch = this.epoch;
    const recent = (at: number) => this.now() - at < FLEET_REUSE_MS;
    let fleet = opts.reuse && this.fleet && recent(this.fleet.at) ? this.fleet : null;
    const shared = this.sharedQueue;
    // Only a read as new as the poll that announced the change: an older one may lack that change.
    if (fleet && shared && shared.order >= fleet.order && recent(shared.at)) {
      const q = await shared.result;
      return q && epoch === this.epoch ? this.queueView(q) : this.fetchQueue();
    }
    // A read of its own since the poll began, and not one to share (it failed in part, or overlapped the
    // poll): the screen may already show something newer than the poll, so Orca is asked again.
    if (fleet && this.asked > fleet.began) fleet = null;
    const own = !fleet;
    const order = fleet ? fleet.order : (this.asked = ++this.readOrder);
    const read = this.readQueue(fleet).finally(() => {
      if (own) this.asked = ++this.readOrder;
    });
    const entry = {
      order,
      at: fleet ? fleet.at : this.now(),
      // A read with a failed part is not shared: the next request tries again, as before.
      result: read.then((q) => (q.errors.length ? null : q), () => null),
    };
    this.sharedQueue = entry;
    void entry.result.then((q) => {
      if (!q && this.sharedQueue === entry) this.sharedQueue = null;
    });
    return this.queueView(await read);
  }

  /** One reader's copy of a queue read, without the cards answered since. */
  private queueView(q: OrcaQueue): OrcaQueue {
    return { bots: q.bots.map(cloneBotStatus), cards: q.cards.filter((c) => !this.isSuppressed(c)), errors: q.errors, awaitingBot: this.awaitingBot };
  }

  private async readQueue(fleet: FleetRead | null): Promise<OrcaQueue> {
    const gen = ++this.queueStarted;
    const epoch = this.epoch;
    const bots = fleet ? fleet.bots.map(cloneBotStatus) : await this.fetchBots({ bypassCache: true });
    const listed = new Set<string>();
    // Stage 1: every bot's needs-you list + single fleet-wide `worktree ps` inside one bounded pool (<= QUEUE_CONCURRENCY).
    type Stage1Task = { kind: "list"; bot: BotStatus } | { kind: "ps" };
    const stage1Tasks: Stage1Task[] = fleet ? [] : [...bots.map((bot) => ({ kind: "list" as const, bot })), { kind: "ps" }];
    let psMap: Map<string, ParsedBotActivity> | null = fleet?.ps ?? null;
    const stage1Results = await mapBounded(stage1Tasks, QUEUE_CONCURRENCY, async (task) => {
      if (task.kind === "ps") {
        psMap = await this.fetchWorktreePsSafe();
        return null;
      }
      try {
        return { ok: true as const, open: await this.fetchBotOpenItems(task.bot.name) };
      } catch (e) {
        return { ok: false as const, error: `${task.bot.name}: ${(e as Error).message}` };
      }
    });
    const lists = (fleet ? fleet.open.map((open) => ({ ok: true as const, open })) : stage1Results.slice(0, bots.length)) as Array<
      { ok: true; open: BotOpenItems } | { ok: false; error: string }
    >;
    // Stage 2: every item show + per-active-bot `bot work list` enrichment inside one bounded pool (<= QUEUE_CONCURRENCY).
    const jobs: Array<{ bot: BotStatus; botIndex: number; it: RawItem; n: number }> = [];
    lists.forEach((res, botIndex) => {
      const bot = bots[botIndex]!;
      if (!res.ok) return;
      const list = res.open.needsYou;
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
    const workListBots = bots.filter((bot) => {
      if (bot.paused) return false;
      const ps = psMap?.get(bot.name);
      return Boolean(ps && (ps.selfWorking || ps.workers.length > 0)) || bot.inProgress > 0;
    });
    type Stage2Task =
      | { kind: "item"; job: { bot: BotStatus; botIndex: number; it: RawItem; n: number } }
      | { kind: "work"; bot: BotStatus };
    const stage2Tasks: Stage2Task[] = [
      ...jobs.map((job) => ({ kind: "item" as const, job })),
      ...workListBots.map((bot) => ({ kind: "work" as const, bot })),
    ];
    const workListMap = new Map<string, RawBotWorkItem[] | null>();
    const stage2Results = await mapBounded(stage2Tasks, QUEUE_CONCURRENCY, async (task) => {
      if (task.kind === "work") {
        workListMap.set(task.bot.name, await this.fetchBotWorkListSafe(task.bot.name));
        return null;
      }
      const { bot, it, n } = task.job;
      try {
        const shown = await this.fetchItemWithEvents(n);
        const card = mapItemToCard(bot.name, shown.item ?? it, shown.events, this.register);
        const waits = waitsOnOwner(shown.item?.status);
        return { card, error: null as string | null, shown, waits, probe: this.gate && waits ? gateProbe(card, shown.events ?? [], (shown.item ?? it).question) : null };
      } catch (e) {
        return { card: mapItemToCard(bot.name, it, [], this.register), waits: true, error: `${bot.name}#${n}: ${(e as Error).message}` };
      }
    });
    const shownItems = stage2Results.slice(0, jobs.length) as Array<{ card: Card; error: string | null; waits: boolean; shown?: RawItemShow; probe?: GateProbe | null }>;
    const newest = gen > this.queueApplied;
    // The list is older than the item itself (by up to FLEET_REUSE_MS): what left needs-you in between is no
    // card any more, and neither is a question held back by the gate. Both leave the bot's count too.
    const held = new Set<string>();
    for (const [j, r] of shownItems.entries()) {
      if (r.shown && newest) this.followSent(r.card, r.shown, r.waits, epoch);
      if (!r.waits) {
        held.add(r.card.id);
        const bot = jobs[j]!.bot;
        bot.needsYou = Math.max(0, bot.needsYou - 1);
        continue;
      }
      if (!r.probe) continue;
      // A read a newer one has already overtaken must not spend an item's bounce on an old question.
      if (gen <= this.queueApplied && !this.gate?.knows(r.probe.ask)) continue;
      if (!this.applyGate(r.card, r.probe)) continue;
      held.add(r.card.id);
      const bot = jobs[j]!.bot;
      bot.needsYou = Math.max(0, bot.needsYou - 1);
    }
    for (const bot of bots) {
      this.applyBotActivity(bot, psMap, workListMap.get(bot.name) ?? null);
    }
    // Keep the list/worker snapshot independent of the active item cache's expiration.
    const snapshot = bots.map(cloneBotStatus);
    this.keepActiveWork(bots, lists.map((l) => (l.ok ? l.open.inProgress : [])));
    await this.includeActiveWork(bots);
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
    // The guard is released once the bot moved the item out of needs-you (listed, absent). An item the list
    // still names keeps it: the next read may use the same list and fail to open the item.
    const present = new Set(all.map((c) => c.id));
    if (newest) {
      this.queueApplied = gen;
      for (const id of [...this.sent.keys()]) {
        const bot = id.split(":")[1] ?? "";
        if (!present.has(id) && listed.has(bot)) this.sent.delete(id);
      }
    }
    const shown = all.filter((c) => !this.isSuppressed(c) && !held.has(c.id));
    // Only the newest read replaces the answer-target cache (a slow older read must not resurrect a
    // card that already left "Needs you").
    if (newest) {
      const routesChanged = this.cards.size !== shown.length ||
        shown.some((c) => {
          const previous = this.cards.get(c.id);
          return !previous || previous.chatRef !== c.chatRef || previous.eventId !== c.eventId;
        });
      this.cards = new Map(shown.map((c) => [c.id, c]));
      // Reuse the fleet probe for /api/bots without extending the bot list's lifetime.
      if (this.botsCache?.signature === botsSignature(bots)) this.botsCache.bots = snapshot;
      if (routesChanged) this.notifyBotsInvalidated();
      return { bots, cards: shown, errors, awaitingBot: this.awaitingBot };
    }
    // A newer read already applied: answer with that fresher cache instead of this stale snapshot.
    return { bots, cards: [...this.cards.values()].filter((c) => !this.isSuppressed(c)), errors, awaitingBot: this.awaitingBot };
  }

  /**
   * What one opened item tells about the answer sent to it. Released: it is back in needs-you after it was
   * seen to leave, or its own history says that it left or was asked again without another ask id to tell by.
   */
  private followSent(card: Card, shown: RawItemShow, waits: boolean, epoch: number): void {
    const s = this.sent.get(card.id);
    if (!s || epoch <= s.epoch) return;
    if (!waits) s.left = true;
    else if (s.left || (!(card.eventId && s.eventId) && askedAgain(shown.events ?? [], s.seen, card.eventId))) this.sent.delete(card.id);
  }

  /** Applies the gate to one freshly read card. True: keep it off the owner's screen. */
  private applyGate(card: Card, probe: GateProbe): boolean {
    const gate = this.gate;
    if (!gate || this.isSuppressed(card)) return false;
    let verdict;
    try {
      verdict = gate.checkOrca({ bot: card.botName, item: card.itemNumber, ...probe });
    } catch {
      return false;
    }
    if (verdict.action === "show") {
      if (verdict.notice?.length) card.gateNotice = verdict.notice;
      return false;
    }
    if (verdict.action === "bounce") {
      const job: Promise<void> = this.sendGateBounce(gate, card, probe, verdict.findings).finally(() => {
        this.gateSends.delete(job);
      });
      this.gateSends.add(job);
    }
    return true;
  }

  private async sendGateBounce(gate: QuestionGate, card: Card, probe: GateProbe, findings: readonly GateFinding[]): Promise<void> {
    try {
      if (!this.liveBots.has(card.botName)) throw new DispatchError("unknown_bot", "bot is not in the live bot list");
      const { subject, body } = formatGateBounceMessage(card, findings, probe.input().questions);
      await this.assertLive(card);
      await this.send(card.botName, card.itemNumber, subject, body);
      gate.markSend(probe.ask, true);
    } catch (e) {
      // `send_unknown` may have been delivered, and `stale_target` means the question is gone anyway.
      // Everything else definitely did not reach the bot: the next read shows the question.
      const code = e instanceof DispatchError ? e.code : "";
      gate.markSend(probe.ask, code === "send_unknown" || code === "stale_target");
    }
  }

  /** Resolves once every bounce hand-off started so far has finished (tests). */
  async gateSettled(): Promise<void> {
    while (this.gateSends.size) await Promise.all([...this.gateSends]);
  }

  /** The cached card a payload points at (read only; used for the answer history). */
  peekCard(cardId: unknown): Card | null {
    return typeof cardId === "string" ? (this.cards.get(cardId) ?? null) : null;
  }

  /** One bounded, single-flight first page per bot for the queue, bot list and summary. */
  private activeWorkFor(bots: BotStatus[]): Promise<SummaryActiveWork[]> {
    const signature = botsSignature(bots);
    const cached = this.activeWorkCache;
    if (cached?.signature === signature && this.now() < cached.expiresAt) return cached.result;
    const entry = { signature, result: this.readActiveWork(bots), expiresAt: Infinity };
    this.activeWorkCache = entry;
    // A superseded request can only update its own detached entry.
    return entry.result.finally(() => { entry.expiresAt = this.now() + this.activeWorkTtlMs; });
  }

  /** The in-progress items a fleet read brought along stand in for a read of their own. */
  private keepActiveWork(bots: BotStatus[], inProgress: RawItem[][]): void {
    const items = bots.flatMap((bot, i) => (bot.paused ? [] : this.activeWorkOf(bot, inProgress[i]!)));
    this.activeWorkCache = { signature: botsSignature(bots), result: Promise.resolve(items), expiresAt: this.now() + this.activeWorkTtlMs };
  }

  private async readActiveWork(bots: BotStatus[]): Promise<SummaryActiveWork[]> {
    const activeBots = bots.filter((b) => !b.paused);
    const perBot = await mapBounded(activeBots, QUEUE_CONCURRENCY, async (bot) => this.activeWorkOf(bot, await this.fetchBotInProgress(bot.name)));
    return perBot.flat();
  }

  private activeWorkOf(bot: BotStatus, items: RawItem[]): SummaryActiveWork[] {
    try {
      const out: SummaryActiveWork[] = [];
      for (const it of items) {
        if (it.status && it.status !== "in-progress" && it.status !== "in_progress") continue;
        const updatedAt = typeof it.updatedAt === "string" ? Date.parse(it.updatedAt) : it.updatedAt;
        const observation = this.observedActivity.get(bot.name);
        if (observation?.id === bot.id) observation.itemAt = latestActivityAt(observation.itemAt, updatedAt);
        const n = Number(it?.number);
        const title = cleanActiveWorkText(String(it?.title ?? (Number.isInteger(n) && n > 0 ? `#${n}` : "Working")), 140);
        const rawDetail = typeof it?.description === "string" && it.description.trim()
          ? it.description
          : typeof it?.chat?.title === "string" && it.chat.title.trim()
            ? it.chat.title
            : "";
        const detail = rawDetail ? cleanActiveWorkText(rawDetail, 120) : "";
        out.push({
          bot: bot.name,
          ...(Number.isInteger(n) && n > 0 ? { itemNumber: n } : {}),
          title: title || `#${n}`,
          status: "in_progress",
          ...(detail ? { detail } : {}),
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  private async includeActiveWork(bots: BotStatus[]): Promise<void> {
    const counts = new Map<string, number>();
    for (const item of await this.activeWorkFor(bots)) counts.set(item.bot, (counts.get(item.bot) ?? 0) + 1);
    for (const bot of bots) {
      bot.inProgress = Math.max(bot.inProgress, counts.get(bot.name) ?? 0);
      bot.led = ledFor(bot);
      const at = this.lastOrcaActivity(bot.name, bot.id);
      if (at) bot.lastActiveAt = at;
    }
  }

  async fetchActiveWork(limit = 8): Promise<SummaryActiveWork[]> {
    const cap = Math.max(0, Math.floor(limit));
    if (cap === 0) return [];
    try {
      const cached = this.activeWorkCache;
      const items = cached && this.now() < cached.expiresAt
        ? await cached.result : await this.activeWorkFor(await this.fetchBots());
      return items.slice(0, cap).map((item) => ({ ...item }));
    } catch {
      return [];
    }
  }

  /**
   * The pending asks of one bot's needs-you list, for the notification hub. An item whose list entry
   * carries the active ask id costs nothing extra. Older Orca lists omit it: a new `lastEventId` may
   * be a comment, an answer or a new ask, so the item history is read with the same rule used when
   * answering, and the result is reused while that revision is unchanged.
   */
  private async pendingCardsOf(bot: string, list: RawItemList, next: Map<string, PendingHistoryKey>): Promise<OrcaPendingCard[]> {
    const out: OrcaPendingCard[] = [];
    for (const item of list.items ?? []) {
      const n = Number(item.number);
      if (!Number.isInteger(n) || n <= 0) continue;
      const base = { cardId: `orca:${bot}:${n}`, agent: item.owner?.name || bot, title: String(item.title ?? `#${n}`) };
      if (item.question?.eventId) {
        out.push({ key: JSON.stringify([n, item.question.eventId]), ...base });
        continue;
      }
      const historyKey = JSON.stringify([bot, n]);
      const revision = item.lastEventId;
      const cached = this.pendingHistory.get(historyKey);
      if (revision && cached?.revision === revision) {
        next.set(historyKey, cached);
        if (cached.card) out.push(cached.card);
        continue;
      }
      const shown = await this.fetchItemWithEvents(n);
      const detail = shown.item ?? item;
      const events = shown.events ?? [];
      const open = waitsOnOwner(detail.status);
      const pending = findPendingAsk(events);
      const answered = !pending && events.some((e) => e.data?.ask?.questions?.length);
      const card: OrcaPendingCard | null =
        open && (!detail.owner?.name || detail.owner.name === bot) && !answered
          ? {
              key: JSON.stringify([n, pending?.eventId ?? detail.question?.eventId ?? null]),
              cardId: base.cardId,
              agent: detail.owner?.name || bot,
              title: String(detail.title ?? base.title),
            }
          : null;
      if (revision) next.set(historyKey, { revision, card });
      if (card) out.push(card);
    }
    return out;
  }

  /**
   * Pending identities as the owner's phone may hear about them: a question the gate is holding back
   * must not ring. A question seen here first is judged (one queue read) before anyone is notified.
   */
  private async withoutHeldAsks(pending: Map<string, OrcaPendingCard[] | null>): Promise<Map<string, OrcaPendingCard[] | null>> {
    const gate = this.gate;
    if (!gate?.enabled) return pending;
    const askOf = (id: string): string | null => {
      const v = (JSON.parse(id) as [number, string | null])[1];
      return typeof v === "string" ? v : null;
    };
    const current = new Set<string>();
    for (const cards of pending.values()) {
      for (const card of cards ?? []) {
        const ask = askOf(card.key);
        if (ask) current.add(ask);
      }
    }
    const fresh = [...current].filter((ask) => !gate.knows(ask) && !this.gateProbed.has(ask));
    this.gateProbed = new Set([...this.gateProbed].filter((ask) => current.has(ask)));
    if (fresh.length) {
      for (const ask of fresh) this.gateProbed.add(ask);
      try {
        // The poll this belongs to has just read the lists: only the questions themselves are read.
        await this.fetchQueue({ reuse: true });
      } catch {
        /* the next poll notifies as if there were no gate */
      }
    }
    return new Map([...pending].map(([bot, cards]) => [
      bot,
      cards && cards.filter((card) => {
        const ask = askOf(card.key);
        return !ask || !gate.holds(ask);
      }),
    ]));
  }

  /**
   * Cheap change detector for the live stream: paused/working state + needs-you item numbers and ask
   * event ids (no `item show`, no media). A bot whose list fails contributes "error" so a recovery
   * also counts as a change.
   *
   * `light` (background-only poll, no stream open): skips the fleet-wide `worktree ps`, which only
   * feeds the on-screen activity, and leaves the activity cache untouched.
   * With a notification observer set, each bot's pending asks are reported too (see pendingCardsOf).
   */
  async fingerprint(opts: FingerprintOptions = {}): Promise<string> {
    const light = opts.light === true;
    const observe = this.onPendingCards;
    const pending = new Map<string, OrcaPendingCard[] | null>();
    const nextHistory = new Map<string, PendingHistoryKey>();
    const epoch = this.epoch;
    const at = this.now();
    const began = ++this.readOrder;
    const bots = await this.fetchBots({ bypassCache: true });
    const open: Array<BotOpenItems | null> = bots.map(() => null);
    type FpTask = { kind: "list"; bot: BotStatus } | { kind: "ps" };
    const tasks: FpTask[] = [...bots.map((bot) => ({ kind: "list" as const, bot })), ...(light ? [] : [{ kind: "ps" as const }])];
    let psMap: Map<string, ParsedBotActivity> | null = null;
    const raw = await mapBounded(tasks, QUEUE_CONCURRENCY, async (task, i) => {
      if (task.kind === "ps") {
        psMap = await this.fetchWorktreePsSafe();
        return null;
      }
      const b = task.bot;
      try {
        // Nobody looks at the work in progress during a background poll, so it is not asked for.
        const items = light ? { needsYou: await this.fetchBotNeedsYou(b.name), inProgress: [] } : await this.fetchBotOpenItems(b.name);
        open[i] = items;
        const list = items.needsYou;
        if (observe) {
          // A failed notification lookup must not turn a valid stream fingerprint into a failure.
          try {
            pending.set(b.name, await this.pendingCardsOf(b.name, list, nextHistory));
          } catch {
            pending.set(b.name, null);
          }
        }
        return [b.name, b.paused, Number(list.counts?.in_progress ?? 0), (list.items ?? []).map((it) => [it.number ?? null, it.question?.eventId ?? null, it.status ?? null, it.lastEventId ?? null])];
      } catch {
        if (observe) pending.set(b.name, null);
        return [b.name, "error"];
      }
    });
    // Kept for the requests this poll causes: only a whole read, and none that an answer has overtaken.
    this.fleet = !light && psMap && open.every((o) => o !== null) && epoch === this.epoch
      ? { at, began, order: ++this.readOrder, bots: bots.map(cloneBotStatus), open: open as BotOpenItems[], ps: psMap }
      : null;
    // Reported only when the observer did not change meanwhile (a stale snapshot never reaches a new hub).
    if (observe && this.onPendingCards === observe) {
      // Keep cached lookups of bots that failed this time, so a recovery does not re-read every item.
      for (const [key, v] of this.pendingHistory) {
        const bot = (JSON.parse(key) as [string, number])[0];
        if (pending.get(bot) === null && !nextHistory.has(key)) nextHistory.set(key, v);
      }
      this.pendingHistory = nextHistory;
      // A question the question gate is holding back must not ring (it never reached the owner).
      const audible = await this.withoutHeldAsks(pending);
      try {
        if (this.onPendingCards === observe) observe(audible);
      } catch {
        /* observer isolation: the stream fingerprint never fails because of notifications */
      }
    }
    const parts = raw.slice(0, bots.length) as Array<unknown[]>;
    // A question the gate releases (timeout, failed bounce, switch off) changes the deck without any Orca change.
    const gatePart = this.gate ? [this.gate.enabled, this.gate.releasedCount()] : [];
    if (light) return createHash("sha256").update(JSON.stringify(["light", parts, ...gatePart])).digest("hex").slice(0, 32);
    const motionParts = bots.map((b) => {
      if (b.paused || !psMap) return [b.name, false, 0];
      const act = composeBotActivity(psMap.get(b.name), null, false);
      return [b.name, act.selfWorking, act.workerCount, act.workers.map((w) => [w.itemNumber ?? null, w.label])];
    });
    const activity = JSON.stringify([parts.map((part) => part.slice(0, 3)), motionParts]);
    if (activity !== this.activitySignature) {
      if (this.activitySignature !== null) {
        this.activeWorkCache = null;
        this.notifyBotsInvalidated();
      }
      this.activitySignature = activity;
    }
    // Some CLI versions omit in_progress counts on needs-you lists: the items themselves let an open
    // rail see work start and stop.
    this.keepActiveWork(bots, open.map((o) => o?.inProgress ?? []));
    const activeItems = (await this.activeWorkFor(bots)).map((item) => [item.bot, item.itemNumber]);
    return createHash("sha256").update(JSON.stringify([parts, motionParts, activeItems, ...gatePart])).digest("hex").slice(0, 32);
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

  /**
   * Sends one owner message directly into an open Orca chat via `orca agent send`.
   * It does not claim, answer or suppress an item, and never falls back to `orchestration send`.
   * Uses `--text=<value>` so bodies starting with `-` / `--` are never parsed as flags.
   */
  async message(_botName: string, chatId: string, body: string, _thread?: string): Promise<string> {
    if (!chatId || /^-|[\s\x00-\x1F\x7F]/.test(chatId)) {
      throw new DispatchError("chat_rejected", "invalid chat id", 400);
    }
    if (!body || !body.trim() || body.includes("\0")) {
      throw new DispatchError("bad_message", "invalid message text", 400);
    }
    const result = await this.runner([
      "agent", "send", "--id", chatId, `--text=${body}`, "--json",
    ]);
    if (result.timedOut) throw new DispatchError("send_unknown", "delivery unconfirmed", 504);
    if (result.code !== 0) throw new DispatchError("chat_rejected", "Orca refused the message", 502);
    // The process can exit after handing the message off but before writing its receipt.
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      /* No verifiable receipt. Never retry automatically. */
      throw new DispatchError("send_unknown", "delivery unconfirmed", 504);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new DispatchError("send_unknown", "delivery unconfirmed", 504);
    }
    const env = parsed as RawEnvelope<{ status?: string; receipt?: { requestId?: string } }>;
    if (env.ok === false) throw new DispatchError("chat_rejected", "Orca refused the message", 502);
    if (env.ok !== true) throw new DispatchError("send_unknown", "delivery unconfirmed", 504);
    const value = env.result;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new DispatchError("send_unknown", "delivery unconfirmed", 504);
    }
    if (value.status === "refused") throw new DispatchError("chat_rejected", "Orca refused the message", 502);
    const requestId = value.status === "accepted" ? value.receipt?.requestId : undefined;
    if (typeof requestId === "string" && requestId.trim().length > 0) return requestId;
    throw new DispatchError("send_unknown", "delivery unconfirmed", 504);
  }

  private async sendBody(body: string, args: string[]): Promise<RunResult> {
    if (!SENDER_RE.test(this.sender)) throw new DispatchError("bad_sender", "invalid sender handle", 500);
    const dir = await mkdtemp(join(tmpdir(), "swipedeck-"));
    const file = join(dir, "body.md");
    try {
      await writeFile(file, body, { mode: 0o600 });
      await chmod(file, 0o600);
      return await this.runner(["orchestration", "send", "--from", this.sender, ...args, "--body-file", file]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async send(botName: string, itemNumber: number, subject: string, body: string, files: readonly string[] = []): Promise<void> {
    const fileArgs: string[] = [];
    for (const f of files) {
      if (f && !f.startsWith("-")) fileArgs.push("--file", f);
    }
    const res = await this.sendBody(body, [
      "--to", `bot:${botName}`, "--item", String(itemNumber), "--type", "handoff", "--subject", subject.replace(/^SWIPE(?:DECK|DUCK) /, orcaSubjectBrand(this.sender) + " "), ...fileArgs,
    ]);
    // Killed at the timeout: Orca may already have accepted the message, so the outcome is unknown
    // (504, never retried). Any other non-zero exit is a definitive failure (502).
    if (res.timedOut) throw new DispatchError("send_unknown", "orca send timed out; the message may already have been delivered (it was not repeated)", 504);
    if (res.code !== 0) {
      // Only relay short, known CLI diagnostics. Other stderr may contain paths or credentials.
      const reason = res.stderr.trim();
      const safe = /^orca: (?:send rejected|permission denied|session not found|unknown bot)$/i.test(reason);
      throw new DispatchError("orca_failed", safe ? "orca send failed: " + reason : "orca send failed", 502);
    }
  }

  /** Frees the in-flight slot. Whatever was read while the answer was on its way is out of date. */
  private release(card: Card): void {
    this.inflight.delete(card.id);
    this.forgetReads();
  }

  /**
   * Claims the in-flight slot for a card. Must be called synchronously right after `validate()` so
   * two concurrent requests can never both pass (no await between the check and the add).
   */
  private claim(card: Card): void {
    if (this.inflight.has(card.id)) {
      throw new DispatchError("already_sending", "an answer for this card is already being sent", 409);
    }
    this.inflight.add(card.id);
    this.forgetReads();
  }

  /**
   * Re-reads the item right before a LIVE send. A definitive stale state (the item left needs-you,
   * changed owner, or its pending ask moved on) evicts the card and refuses with 409 `stale_target`;
   * a CLI failure is transient and surfaces as a non-409 error (nothing is sent either way).
   * Returns the item's newest event id ("" when it has none): what comes after it came after the answer.
   */
  private async assertLive(card: Card): Promise<string> {
    let shown: RawItemShow;
    try {
      shown = await this.fetchItemWithEvents(card.itemNumber);
    } catch (e) {
      throw new DispatchError("orca_unavailable", "live check failed", 503);
    }
    const item = shown.item;
    const status = item?.status;
    const open = !!item && waitsOnOwner(status);
    const owner = item?.owner?.name;
    let stale = !open || (typeof owner === "string" && owner.length > 0 && owner !== card.botName);
    if (!stale) {
      // When the event history carries asks, it is the only authority: an answered newest ask means
      // nothing is pending (never fall back to item.question then). Without ask events (empty or
      // legacy history) the item's own question is the pending ask.
      const events = shown.events ?? [];
      const hasAskEvents = events.some((ev) => Array.isArray(ev.data?.ask?.questions) && ev.data!.ask!.questions.length > 0);
      const liveEventId = hasAskEvents ? (findPendingAsk(events)?.eventId ?? null) : (item?.question?.eventId ?? null);
      // A card answered without an ask id is stale once the item carries a pending ask (and vice versa).
      stale = (card.eventId ?? null) !== liveEventId;
    }
    if (stale) {
      this.cards.delete(card.id);
      throw new DispatchError("stale_target", "the item is no longer waiting on this question; refresh first", 409);
    }
    return shown.events?.at(-1)?.id ?? "";
  }

  private answerSent(card: Card, meta?: { handling?: ResolutionHandling; payloadBytes?: number }): void {
    try {
      this.onAnswerSent?.(card, meta);
    } catch {
      /* A watcher never fails a send that already went out. */
    }
  }

  /** Live check + send + sent-guard for a card already claimed with `claim()`. Always releases it. */
  private async deliverClaimed(
    card: Card,
    subject: string,
    body: string,
    files: readonly string[] = [],
  ): Promise<void> {
    const payloadBytes = Buffer.byteLength(body, "utf8");
    // Orca external delivery always sends `orchestration send --type handoff`, which wakes the Bot
    // (upstream Orca CLI lacks external `--as-owner --answer-ask --no-wake`), so handling is honestly
    // always "action_required" and chatUnread watching remains active.
    const handling: ResolutionHandling = "action_required";
    try {
      const seen = await this.assertLive(card);
      try {
        await this.beforeAnswerSend?.(card);
      } catch {
        /* Only the watch's starting point is lost; the answer still goes out. */
      }
      try {
        await this.send(card.botName, card.itemNumber, subject, body, files);
      } catch (e) {
        // Possibly delivered: guard the card like a sent one so a re-answer cannot deliver twice.
        if (e instanceof DispatchError && e.code === "send_unknown") {
          this.markSent(card, seen);
          this.cards.delete(card.id);
          this.answerSent(card, { handling, payloadBytes });
        }
        throw e;
      }
      this.markSent(card, seen);
      this.cards.delete(card.id);
      this.answerSent(card, { handling, payloadBytes });
    } finally {
      this.release(card);
    }
  }

  async dispatchDecision(
    p: DecisionPayload,
    runMode: RunMode,
    attachments: readonly ResolvedChatAttachment[] = [],
  ): Promise<DispatchResult> {
    const note = checkDecisionShape(p);
    if (runMode === "sandbox" || p.mode !== "live") {
      return { ok: true, sent: false, sandbox: true, message: "SANDBOX: 送信はシミュレーションのみ" };
    }
    if (p.confirmLive !== true) throw new DispatchError("confirm_live", "LIVE dispatch needs confirmLive: true");
    const card = this.validate(p);
    this.claim(card);
    let built: ReturnType<typeof buildDecisionMessage>;
    try {
      built = buildDecisionMessage(card, p, note, { attachments });
    } catch (e) {
      this.release(card);
      throw e;
    }
    const files = attachments
      .map((a) => a.realPath)
      .filter((fp): fp is string => typeof fp === "string" && fp.length > 0);
    let result: PlannedResult | undefined;
    let seen: string | undefined;
    try {
      const { plan } = built;
      if (plan && "wakeTriggered" in plan) {
        result = plan;
        if (!result.wakeTriggered) seen = await this.assertLive(card);
      } else if (plan) {
        // A failed handoff can be retried. A mutation with an uncertain result cannot.
        const previous = this.undelivered.get(card.id);
        if (previous && previous.event === card.eventId) result = previous.result;
        else {
          seen = await this.assertLive(card);
          result = await executeAction(plan, this.actionRunners, {
            itemId: card.itemNumber, expectedVersion: loadedVersion.get(card), held: built.held,
          });
          if (result.actionOutcome.status === "fallback_error") this.undelivered.set(card.id, { event: card.eventId, result });
        }
      }
      if (result && !result.wakeTriggered) {
        this.settle(card.id, card.eventId ?? "", this.now(), this.epoch, seen);
        this.cards.delete(card.id);
        this.release(card);
        return { ok: true, sent: true, sandbox: false, ...result, message: "Answer saved" };
      }
    } catch (e) {
      this.release(card);
      throw e;
    }
    const outcome = result?.actionOutcome;
    const tag = outcome?.fallbackWake ? `[自動実行フォールバック: ${outcome.actionId} / ${outcome.reasonCode}]\n` : "";
    await this.deliverClaimed(card, built.subject, tag + built.body, files);
    this.undelivered.delete(card.id);
    return { ok: true, sent: true, sandbox: false, handling: "action_required", ...result, message: `bot:${card.botName} #${card.itemNumber} へ送信しました` };
  }

  /** LIVE "分からん": sends the hand-off and guards the card. The caller updates the lexicon. */
  async dispatchClarify(p: ClarifyPayload, runMode: RunMode, attachments: readonly ResolvedChatAttachment[] = []): Promise<DispatchResult & { request: ClarifyRequest; card?: Card }> {
    const request = checkClarify(p);
    if (runMode === "sandbox" || p.mode !== "live") {
      return { ok: true, sent: false, sandbox: true, message: "SANDBOX: 言い直しの依頼はシミュレーションのみ", request };
    }
    if (p.confirmLive !== true) throw new DispatchError("confirm_live", "LIVE dispatch needs confirmLive: true");
    const card = this.validate(p);
    this.claim(card);
    let msg: { subject: string; body: string };
    try {
      msg = formatClarifyMessage(card, request, { attachments });
    } catch (e) {
      this.release(card);
      throw e;
    }
    const files = attachments.map((a) => a.realPath).filter((fp): fp is string => !!fp);
    await this.deliverClaimed(card, msg.subject, msg.body, files);
    return { ok: true, sent: true, sandbox: false, ...escalate(card, "escalated_clarify"), message: `bot:${card.botName} #${card.itemNumber} へ言い直しを頼みました`, request, card };
  }

  async dispatchComment(
    p: CommentPayload,
    runMode: RunMode,
    attachments: readonly ResolvedChatAttachment[] = [],
  ): Promise<DispatchResult> {
    const { text, chips, questionContext } = checkComment(p, { attachmentCount: attachments.length });
    if (runMode === "sandbox" || p.mode !== "live") {
      return { ok: true, sent: false, sandbox: true, message: "SANDBOX: コメント送信はシミュレーションのみ" };
    }
    if (p.confirmLive !== true) throw new DispatchError("confirm_live", "LIVE dispatch needs confirmLive: true");
    const card = this.validate(p);
    this.claim(card);
    let msg: { subject: string; body: string };
    try {
      // Index from the client, total + prompt from the card (single-question cards keep the legacy wording).
      msg = formatCommentMessage(card, text, chips, {
        questionContext: resolveQuestionContext(card, questionContext),
        attachments,
      });
    } catch (e) {
      this.release(card);
      throw e;
    }
    const files = attachments
      .map((a) => a.realPath)
      .filter((fp): fp is string => typeof fp === "string" && fp.length > 0);
    await this.deliverClaimed(card, msg.subject, msg.body, files);
    return { ok: true, sent: true, sandbox: false, ...planComment(card, p, attachments.length > 0), message: `bot:${card.botName} #${card.itemNumber} へコメントを送信しました` };
  }
}
