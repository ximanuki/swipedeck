// Generic HTTP inbox: any agent that can speak HTTP (directly, or through the MCP bridge in src/mcp)
// pushes an ask with `POST /api/inbox/asks`, the owner answers it on the deck like an Orca card, and
// the agent reads the resolution back (`GET /api/inbox/asks/:id[/wait]`).
//
// - Ids are minted here (96-bit random hex); a client-supplied id is never used.
// - Cards reuse the Orca ask grammar (ask.ts / card-core.ts): same layers, kinds, risk and answer rules.
// - Media paths go through the same MediaRegistry / checkMediaPath boundary as Orca attachments.
// - State is persisted atomically (temp file + rename, 0600 in a 0700 directory) so pending asks and the
//   item-number counter survive restarts. `storePath: null` keeps everything in memory (tests).

import { envValue } from "./brand-env";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { cleanActionOutcome, validateAction, validateAskKeys } from "./action-input";
import { escalate, executeAction, planComment, runBounded, type PlannedResult, type ActionRunners } from "./actions";
import type { ActionOutcome, WhitelistedAction } from "../shared/types";
import { optionAction, stripControlDirectives, clipCode, CODE_BLOCKS_MAX, CODE_LABEL_MAX, CODE_LANG_RE, composeDetail, hasStructuredFields, normalizeReversible, parseLayers, parsePlainOption, plainForOption, type RawAsk, type RawAskOption, type RawAskQuestion } from "./ask";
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
  resolveDecisionHandling,
  resolveQuestionContext,
  guessAspect,
  mediaKind,
  OPEN_CHOICES,
  type ClarifyRequest,
} from "./card-core";
import { AGENT_IDENTITY_KEY_MAX, agentIdentityKey, isValidBotName } from "../shared/bot-name";
import { mergeBotWorkers } from "../shared/rail-motion";
import { clarifyRequestText, reasonTitles } from "../shared/clarify";
import { fromErabo } from "./erabo";
import { GATE_RULES, type GateRule } from "../shared/question-gate";
import type { EraboBrief } from "../shared/types";
import { sanitizeHttpUrl } from "../shared/links";
import type { ChatAttachment } from "../shared/agent-chat";
import { MAX_ANSWERS } from "../shared/answer";
import { COMPARE_KEYS, OPTION_ON_SELECT_VALUES, OPTION_WAKE_VALUES, RESOLUTION_HANDLINGS } from "../shared/types";
import type { BotStatus, Card, CardLink, CardPriority, CardTimeout, ChoiceKind, CompareFields, ClarifyLang, ClarifyPayload, ClarifyReason, ClarifyReasonId, ClarifyVisualStyle, CodeBlock, CommentPayload, DecisionPayload, DispatchResult, HistoryCardSnapshot, MediaAsset, MultiBy, OptionOnSelect, OptionWake, QuestionContext, ResolutionHandling, Reversible, Term, TimeoutAction } from "../shared/types";
import { CARD_PRIORITIES } from "../shared/types";
import { attachmentView, sanitizeAttachmentList, type ResolvedChatAttachment } from "./chat-attachments";
import { checkStatePath, resolveDataDir } from "./security";
import { buildClarifySnapshot, buildCommentSnapshot, buildDecisionSnapshot, buildInboxSnapshotFromStored, sanitizeSnapshot } from "./history-detail";

// ---------------------------------------------------------------------------
// Limits (each one has a reason; everything else is bounded by the 64 KiB request body cap)
// ---------------------------------------------------------------------------

/** The card header is one line on a phone; longer text belongs in `context` (layer 3). */
export const INBOX_TITLE_MAX = 200;
/** A card holds at most MAX_ANSWERS questions (ask.ts keeps 8, answers are validated against 8). */
export const INBOX_QUESTIONS_MAX = MAX_ANSWERS;
/** `用語:` glossary: parseTerms keeps 12 terms, words up to 40 chars and notes up to 200 chars. */
export const INBOX_TERMS_MAX = 12;
export const INBOX_TERM_WORD_MAX = 40;
export const INBOX_TERM_NOTE_MAX = 200;
/** Same bound as the Orca side-chat pill (mapItemToCard). */
export const INBOX_SESSION_MAX = 120;
/**
 * Pending asks at once. The deck is read by one human; hundreds of open cards means a runaway agent
 * loop, so the inbox refuses more (429) and the loop fails loudly instead of burying real questions.
 */
export const INBOX_PENDING_MAX = 200;
/**
 * Settled asks kept for `GET /api/inbox/asks/:id`. The whole store is rewritten on every change, so
 * history is bounded; the oldest settled asks are dropped first (pending asks are never dropped).
 */
export const INBOX_SETTLED_KEEP = 500;
/** Default and maximum single long-poll (`/wait`). 120 s stays under common proxy / client idle timeouts. */
export const INBOX_WAIT_DEFAULT_MS = 60_000;
export const INBOX_WAIT_MAX_MS = 120_000;

/** Structured option fields (effect / agentDoes / youDo / why): one line each on a phone. */
export const INBOX_OPTION_FIELD_MAX = 500;
/** `code` blocks: same count as fenced blocks; one block's content before clipping. */
export const INBOX_CODE_MAX = CODE_BLOCKS_MAX;
export const INBOX_CODE_CONTENT_MAX = 32 * 1024;
/** `expiresAt` / `timeoutSeconds`: raised to at least 5 s ahead, capped at 7 days (a countdown, not a calendar). */
export const INBOX_EXPIRY_MIN_MS = 5_000;
export const INBOX_EXPIRY_MAX_MS = 7 * 24 * 3600_000;
/** Optional deduplication key on POST /api/inbox/asks & MCP ask_owner. */
export const INBOX_IDEMPOTENCY_KEY_MAX = 128;
/** Query limit bounds for GET /api/inbox/asks & MCP list_asks. */
export const INBOX_LIST_LIMIT_DEFAULT = 20;
export const INBOX_LIST_LIMIT_MAX = 100;
/** Exponential backoff bounds when an expiry sweep fails to persist to disk. */
export const INBOX_SWEEP_BACKOFF_BASE_MS = 1_000;
export const INBOX_SWEEP_BACKOFF_MAX_MS = 60_000;

/** Display name when the agent sends none (or nothing usable). */
export const DEFAULT_AGENT_NAME = "Agent";

const ID_RE = /^[0-9a-f]{24}$/;
const CARD_PREFIX = "inbox:";
const STORE_VERSION = 1;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type InboxStatus = "pending" | "answered" | "clarify" | "comment" | "cancelled";
export type InboxListStatus = "pending" | "answered" | "cancelled" | "all";
export const INBOX_LIST_STATUSES: readonly InboxListStatus[] = ["pending", "answered", "cancelled", "all"];

/** Optional notification priority on an inbox ask (Q8). Omitted = "normal". */
export type InboxPriority = CardPriority;
export const INBOX_PRIORITIES: readonly InboxPriority[] = CARD_PRIORITIES;

/**
 * `onTimeout`: what an ask does by itself once `expiresAt` passes unanswered. Without it the card keeps
 * waiting (as before). "renotify" sends one reminder push notification and keeps the card waiting.
 */
export type InboxOnTimeout = TimeoutAction;
export const INBOX_ON_TIMEOUT_VALUES: readonly InboxOnTimeout[] = ["stop", "recommended", "renotify", "cancel"];

/** Why the server ran a different default than the one the agent asked for. */
export type InboxTimeoutInstead = "renotify" | "irreversible" | "no_recommendation" | "reversible_unconfirmed";

/** What the server did when the deadline passed (resolution.appliedDefault). */
export interface InboxAppliedDefault {
  /** What was done: "stop" / "cancel" (status cancelled) or "recommended" (status answered). */
  action: TimeoutAction;
  /** What the agent asked for with `onTimeout` (or "cancel" for `cancelOnTimeout: true`). */
  requested: InboxOnTimeout;
  /** Set when `action` differs from `requested`: why. */
  instead?: InboxTimeoutInstead;
  /** "recommended": the answers that were applied (the same list as resolution.answers). */
  answers?: InboxAnswer[];
}

export interface InboxListOptions {
  status?: InboxListStatus;
  /** Case-insensitive substring match against the ask's `session`. */
  session?: string;
  /** Substring match after folding case, compatibility characters and whitespace. */
  agent?: string;
  /** Exact agent identity (`normalizeAgentKey`) match against the ask's `agent` (used for per-agent token isolation). */
  exactAgent?: string;
  /** Maximum items to return (clamped to 1..100 when supplied). */
  limit?: number;
  /** Result order: "newest" (default for HTTP/MCP queries) or "oldest" (default for internal list()). */
  order?: "newest" | "oldest";
}

export interface InboxAnswer {
  erabo?: {questionId: string; optionId: string};
  /** Question index (0-based). */
  q: number;
  prompt: string;
  /** Index into that question's `options`; null for the built-in review / open choices. */
  option: number | null;
  label: string;
  /**
   * "reply" for the agent's own options; go / reject / god for the built-in choices; "comment" when
   * the owner answered this question in their own words (multi-question asks only).
   */
  kind: ChoiceKind | "comment";
  /** "comment" for a free-comment answer (then `option` is null and `label` / `comment` hold the text). */
  via?: "comment";
  comment?: string;
  /** Path-free attachment metadata attached to a per-question comment answer. */
  attachments?: ChatAttachment[];
  /** Multi-select answer: `option` is null, `label` joins the labels with ", ". */
  multi?: true;
  /** Multi-select: the chosen option indices, agent order. */
  options?: number[];
  /** Multi-select: the chosen labels, same order as `options`. */
  labels?: string[];
  /** Who made it multi: "ask" (multi: true), "hint" (the prompt's wording) or "owner" (the owner's toggle). */
  multiBy?: MultiBy;
}

export interface InboxResolution {
  status: Exclude<InboxStatus, "pending">;
  /** Human-readable summary (the same wording an Orca bot receives, minus the Orca CLI directive). */
  summary: string;
  answers?: InboxAnswer[];
  /** `reasons` / `visualStyle` / `lang` are missing on asks settled before they existed. */
  clarify?: { reason: ClarifyReason; reasons?: ClarifyReasonId[]; visualStyle?: ClarifyVisualStyle; lang?: ClarifyLang; reasonText: string; request: string; unknownTerms: string[]; note: string | null; attachments?: ChatAttachment[] };
  /** `questionContext`: the question of a multi-question ask the comment was written on (server-resolved). */
  comment?: { text: string; chips: string[]; questionContext?: QuestionContext; attachments?: ChatAttachment[] };
  note?: string | null;
  /** True when an irreversible choice was confirmed with the 0.65 s hold. */
  held?: boolean;
  /** swipe-<dir> / tap / sequence (answers only); "default" when the recommended option was applied at the deadline. */
  via?: string;
  /** "expired": the deadline passed without an answer and the ask's `onTimeout` default was applied. */
  reason?: "expired";
  /** With reason "expired": which default was applied (absent on records written before `onTimeout`). */
  appliedDefault?: InboxAppliedDefault;
  /** Whether the agent needs to wake for this resolution ("action_required") or only record it ("record_only"). */
  handling?: ResolutionHandling;
  actionOutcome?: ActionOutcome;
  wakeTriggered?: boolean;
  /** Set to "done" when settled as record_only via options carrying onSelect: "done". */
  onSelect?: OptionOnSelect;
  /** Epoch ms when the agent read back this settled resolution (null until read). */
  readBackAt?: number | null;
  answeredAt: number;
}

interface StoredMedia {
  path: string;
  name: string;
  mime?: string;
}

interface StoredAsk {
  erabo?: EraboBrief;
  id: string;
  /** Only set by the local practice route, never copied from an ask payload. */
  practice?: true;
  /** Question-gate rules this ask still tripped when it was let through. Set by the server, never by a payload. */
  gateNotice?: GateRule[];
  itemNumber: number;
  agent: string;
  /** Normalized agent key authenticated via per-agent token when created (undefined for legacy shared token). */
  authAgentKey?: string;
  title: string;
  /** Composed context: structured lines (決めること: …) first, then the agent's raw context. */
  context: string;
  decide?: string;
  stopped?: string;
  reassurance?: string;
  terms: Term[];
  questions: RawAskQuestion[];
  media: StoredMedia[];
  links: CardLink[];
  session?: string;
  doneMeans: string;
  /** Agent-supplied code / diff blocks (merged with fenced blocks of the context). */
  code?: CodeBlock[];
  /** Epoch ms: the agent stops waiting then (countdown on the card). */
  expiresAt?: number;
  /** When true (from cancelOnTimeout: true with expiresAt), the server withdraws the ask once now >= expiresAt. */
  cancelOnExpiry?: boolean;
  /** What to do once now >= expiresAt (only stored with expiresAt). Absent = keep waiting. */
  onTimeout?: InboxOnTimeout;
  /** Epoch ms when a one-time `onTimeout: "renotify"` reminder was sent (prevents infinite loops). */
  renotifiedAt?: number;
  /** Optional notification priority ("high" / "normal" / "low"). Absent = "normal". */
  priority?: InboxPriority;
  /** Optional caller-supplied deduplication key (1..128 chars). */
  idempotencyKey?: string;
  status: InboxStatus;
  createdAt: number;
  updatedAt: number;
  resolution?: InboxResolution;
  /** Crash recovery. Save the answer before invoking a side effect and never auto-retry it. */
  actionPending?: InboxResolution;
  /** Bounded snapshot captured when the owner settled this ask (Item #372). */
  snapshot?: HistoryCardSnapshot;
}

/** A structured answer option as API callers see it. */
export interface InboxOptionView extends CompareFields {
  action?: WhitelistedAction;
  label: string;
  detail?: string;
  effect?: string;
  agentDoes?: string;
  youDo?: string;
  reversible?: Reversible;
  why?: string;
  wake?: OptionWake;
  onSelect?: OptionOnSelect;
}

/** What API callers see. Local media paths are never echoed back (names only). */
export interface InboxAskView {
  id: string;
  cardId: string;
  itemNumber: number;
  agent: string;
  /** Normalized agent key authenticated via per-agent token when created (undefined for legacy shared token). */
  authAgentKey?: string;
  title: string;
  status: InboxStatus;
  createdAt: number;
  updatedAt: number;
  questions: Array<{ prompt: string; options: InboxOptionView[]; recommended?: number; multi?: true }>;
  media: Array<{ name: string; attached: boolean }>;
  links: CardLink[];
  session?: string;
  expiresAt?: number;
  cancelOnExpiry?: boolean;
  /** The ask's `onTimeout` as sent ("cancel" for `cancelOnTimeout: true`); absent = the card keeps waiting. */
  onTimeout?: InboxOnTimeout;
  /** Pending with onTimeout: when the server applies it (expiresAt, or INBOX_TIMEOUT_GRACE_MS later when it applies the recommended option). */
  defaultAt?: number;
  /** Epoch ms when `onTimeout: "renotify"` sent its one-time reminder (card stays pending). */
  renotifiedAt?: number;
  /** Optional notification priority ("high" / "normal" / "low"); omitted means "normal". */
  priority?: InboxPriority;
  idempotencyKey?: string;
  resolution: InboxResolution | null;
}

/** Change notifications (SSE `ask_created` / `ask_resolved` / `ask_renotify`). Sent only after the store was written. */
export type InboxChange =
  | { type: "ask_created"; askId: string; cardId: string; agent: string; itemNumber: number; title: string; priority?: InboxPriority }
  | { type: "ask_renotify"; askId: string; cardId: string; agent: string; itemNumber: number; title: string; priority?: InboxPriority }
  | { type: "ask_resolved"; askId: string; cardId: string; agent: string; itemNumber: number; title: string; status: Exclude<InboxStatus, "pending">; reason?: "expired"; handling?: ResolutionHandling; actionOutcome?: ActionOutcome };

export interface InboxWaitResult {
  ok: true;
  status: InboxStatus;
  ask: InboxAskView;
}

export type InboxRegister = (path: string, name: string) => { id: string; mime: string; size: number } | null;

export interface GenericInboxOptions {
  actionRunners?: ActionRunners;
  /** JSON store path; null = memory only. Default: SWIPEDECK_INBOX_STORE, then <data dir>/inbox.json. */
  storePath?: string | null;
  /** Registers a local media path (MediaRegistry.register: checkMediaPath policy). */
  register: InboxRegister;
  log?: (msg: string) => void;
  now?: () => number;
  /** Initial backoff (ms) after a failed expiry sweep write (default 1000 ms; tests may lower). */
  sweepBackoffBaseMs?: number;
  /** Maximum backoff (ms) after repeated failed expiry sweep writes (default 60000 ms). */
  sweepBackoffMaxMs?: number;
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

export function resolveInboxStorePath(opt: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  if (opt === null) return null;
  const p = opt ?? (envValue("INBOX_STORE", env)?.trim() || join(resolveDataDir(env), "inbox.json"));
  return checkStatePath(p, "inbox store");
}

/** Atomic write: temp file (0600) in the same directory, then rename. The directory is created 0700. */
export function writeFileAtomic(path: string, data: string): void {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

function bad(message: string, code = "bad_ask"): DispatchError {
  return new DispatchError(code, message, 400);
}

/** One line: control characters and line breaks become spaces (the `決めること:` grammar is line based). */
function oneLine(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
}

function optString(v: unknown, field: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw bad(`${field} must be a string`);
  return v;
}

/** Inbox lookup only. Keep the validated display name for storage and delivery. */
export function normalizeAgentKey(name: string): string {
  return agentIdentityKey(name);
}

/**
 * Display name for the agent: a valid bot name as is (Unicode letters/digits, space _ . -), otherwise
 * the usable characters of it, otherwise "Agent". Same rule as Orca bot names (src/shared/bot-name.ts).
 */
export function sanitizeAgentName(raw: unknown, fallback = DEFAULT_AGENT_NAME): string {
  // Plain boolean (not the type guard), so the failing branch keeps `string`.
  const valid = (s: string): boolean => isValidBotName(s);
  const fb = valid(fallback) ? fallback : DEFAULT_AGENT_NAME;
  if (typeof raw !== "string") return fb;
  // Compose first: a decomposed "カ" + U+3099 would lose its mark below and turn into another agent's name.
  const trimmed = raw.normalize("NFC").trim();
  if (valid(trimmed)) return trimmed;
  const cleaned = trimmed
    .replace(/[^\p{L}\p{N} _.-]+/gu, " ")
    .replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .slice(0, 64)
    .trim();
  return valid(cleaned) ? cleaned : fb;
}

const OPTION_TEXT_FIELDS = ["effect", "agentDoes", "botDoes", "youDo", "why", ...COMPARE_KEYS] as const;

function checkOptions(v: unknown, field: string): RawAskOption[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw bad(`${field} must be an array of { label, detail?, change?, pros?, cons?, effort?, effect?, agentDoes?, youDo?, reversible?, why? }`);
  return v.map((o, i) => {
    if (!o || typeof o !== "object") throw bad(`${field}[${i}] must be an object`);
    const r = o as Record<string, unknown>;
    const { label, detail } = r;
    if (typeof label !== "string" || !label.trim()) throw bad(`${field}[${i}].label must be a non-empty string`);
    if (detail !== undefined && detail !== null && typeof detail !== "string") throw bad(`${field}[${i}].detail must be a string`);
    const out: RawAskOption = { label: label.trim(), ...(typeof detail === "string" && detail.trim() ? { detail: detail.trim() } : {}) };
    try {
      const action = optionAction({ detail: out.detail, action: r.action as WhitelistedAction | undefined }, true);
      if (action) {
        out.action = action;
        if (out.detail && /action:/i.test(out.detail)) {
          const parsed = parsePlainOption(out.detail);
          if (parsed.onSelect) out.onSelect = parsed.onSelect;
          if (parsed.wake) out.wake = parsed.wake;
          const clean = stripControlDirectives(out.detail);
          if (clean) out.detail = clean;
          else delete out.detail;
        }
      }
    } catch { throw bad(`${field}[${i}].action is invalid`); }
    for (const k of OPTION_TEXT_FIELDS) {
      const val = r[k];
      if (val === undefined || val === null) continue;
      if (typeof val !== "string") throw bad(`${field}[${i}].${k} must be a string`);
      const line = oneLine(val);
      if (line.length > INBOX_OPTION_FIELD_MAX) throw bad(`${field}[${i}].${k} exceeds ${INBOX_OPTION_FIELD_MAX} chars`);
      // The 戻せない（理由） / ／ grammar must survive a round trip through `detail`.
      // botDoes is an alias of agentDoes; an explicit agentDoes wins.
      if (k === "botDoes" && out.agentDoes) continue;
      if (line) out[k === "botDoes" ? "agentDoes" : k] = line.replace(/／/g, "/");
    }
    if (r.reversible !== undefined && r.reversible !== null) {
      const rev = normalizeReversible(r.reversible);
      if (!rev) throw bad(`${field}[${i}].reversible must be true, false, "yes", "no" or "unknown"`);
      out.reversible = rev;
    }
    if (r.wake !== undefined && r.wake !== null) {
      if (typeof r.wake !== "string" || !(OPTION_WAKE_VALUES as readonly string[]).includes(r.wake)) {
        throw bad(`${field}[${i}].wake must be one of ${OPTION_WAKE_VALUES.map((x) => `"${x}"`).join(", ")}`);
      }
      out.wake = r.wake as OptionWake;
    }
    if (r.onSelect !== undefined && r.onSelect !== null) {
      if (typeof r.onSelect !== "string" || !(OPTION_ON_SELECT_VALUES as readonly string[]).includes(r.onSelect)) {
        throw bad(`${field}[${i}].onSelect must be one of ${OPTION_ON_SELECT_VALUES.map((x) => `"${x}"`).join(", ")}`);
      }
      out.onSelect = r.onSelect as OptionOnSelect;
    }
    return out;
  });
}

function checkCode(v: unknown): CodeBlock[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw bad("code must be an array of { label?, lang?, content }");
  if (v.length > INBOX_CODE_MAX) throw bad(`code: at most ${INBOX_CODE_MAX} blocks per card`);
  return v.map((c, i) => {
    if (!c || typeof c !== "object") throw bad(`code[${i}] must be an object`);
    const { label, lang, content } = c as Record<string, unknown>;
    if (typeof content !== "string" || !content.trim()) throw bad(`code[${i}].content must be a non-empty string`);
    if (content.length > INBOX_CODE_CONTENT_MAX) throw bad(`code[${i}].content exceeds ${INBOX_CODE_CONTENT_MAX} chars`);
    if (label !== undefined && label !== null && typeof label !== "string") throw bad(`code[${i}].label must be a string`);
    if (lang !== undefined && lang !== null && (typeof lang !== "string" || !CODE_LANG_RE.test(lang))) throw bad(`code[${i}].lang must be 1-32 letters, digits or + # . _ -`);
    const l = typeof label === "string" ? oneLine(label).slice(0, CODE_LABEL_MAX) : "";
    return { ...(l ? { label: l } : {}), ...(typeof lang === "string" ? { lang: lang.toLowerCase() } : {}), content: clipCode(content) };
  });
}

/** `expiresAt` (epoch ms) or `timeoutSeconds` -> epoch ms, bounded; undefined when neither is sent. */
function checkExpiry(expiresAt: unknown, timeoutSeconds: unknown, now: number): number | undefined {
  if (expiresAt !== undefined && expiresAt !== null) {
    if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) throw bad("expiresAt must be a finite epoch-milliseconds number");
    if (expiresAt <= now) throw bad("expiresAt must be in the future");
    return Math.floor(Math.min(Math.max(expiresAt, now + INBOX_EXPIRY_MIN_MS), now + INBOX_EXPIRY_MAX_MS));
  }
  if (timeoutSeconds !== undefined && timeoutSeconds !== null) {
    if (typeof timeoutSeconds !== "number" || !Number.isFinite(timeoutSeconds)) throw bad("timeoutSeconds must be a finite number");
    if (timeoutSeconds <= 0) return undefined;
    const ms = Math.min(Math.max(timeoutSeconds * 1000, INBOX_EXPIRY_MIN_MS), INBOX_EXPIRY_MAX_MS);
    return Math.floor(now + ms);
  }
  return undefined;
}

/** `multi`: true (2+ options) or absent; false / null mean single select. */
function checkMulti(v: unknown, count: number, field: string): true | undefined {
  if (v === undefined || v === null || v === false) return undefined;
  if (v !== true) throw bad(`${field} must be a boolean`);
  if (count < 2) throw bad(`${field} needs at least 2 options`);
  return true;
}

function checkRecommended(v: unknown, count: number, field: string): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v >= count) throw bad(`${field} must be an option index (0..${Math.max(0, count - 1)})`);
  return v;
}

/** Optional `idempotencyKey`: trimmed string, 1..128 chars, no control characters. */
export function checkIdempotencyKey(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw bad("idempotencyKey must be a string");
  const trimmed = v.trim();
  if (!trimmed) throw bad(`idempotencyKey must be a non-empty string (1..${INBOX_IDEMPOTENCY_KEY_MAX} chars)`);
  if (/[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) throw bad("idempotencyKey must not contain control characters");
  if (trimmed.length > INBOX_IDEMPOTENCY_KEY_MAX) throw bad(`idempotencyKey exceeds ${INBOX_IDEMPOTENCY_KEY_MAX} chars`);
  return trimmed;
}

/** Separators of the `用語:` line: a word must not contain them, a note must not split the list. */
const TERM_WORD_FORBIDDEN = /[／;；＝=：:]/;
const TERM_NOTE_SEPARATORS = /[／;；]/g;

function checkTerms(v: unknown): Term[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw bad("terms must be an array of { word, note }");
  if (v.length > INBOX_TERMS_MAX) throw bad(`terms: at most ${INBOX_TERMS_MAX} (the card glossary keeps ${INBOX_TERMS_MAX})`);
  return v.map((t, i) => {
    if (!t || typeof t !== "object") throw bad(`terms[${i}] must be an object`);
    const { word, note } = t as Record<string, unknown>;
    if (typeof word !== "string" || !oneLine(word)) throw bad(`terms[${i}].word must be a non-empty string`);
    if (typeof note !== "string" || !oneLine(note)) throw bad(`terms[${i}].note must be a non-empty string`);
    const w = oneLine(word);
    if (w.length > INBOX_TERM_WORD_MAX) throw bad(`terms[${i}].word exceeds ${INBOX_TERM_WORD_MAX} chars`);
    if (TERM_WORD_FORBIDDEN.test(w)) throw bad(`terms[${i}].word must not contain ／ ; ； ＝ = ： :`);
    const n = oneLine(note).replace(TERM_NOTE_SEPARATORS, "、");
    if (n.length > INBOX_TERM_NOTE_MAX) throw bad(`terms[${i}].note exceeds ${INBOX_TERM_NOTE_MAX} chars`);
    return { word: w, note: n };
  });
}

function checkMediaInput(v: unknown): StoredMedia[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw bad("media must be an array of { path, name? }");
  return v.map((m, i) => {
    if (!m || typeof m !== "object") throw bad(`media[${i}] must be an object`);
    const { path, name, mime } = m as Record<string, unknown>;
    if (typeof path !== "string" || !path) throw bad(`media[${i}].path must be a non-empty string`);
    if (name !== undefined && name !== null && typeof name !== "string") throw bad(`media[${i}].name must be a string`);
    const fallback = path.split(/[/\\]/).pop() || "media";
    const shown = typeof name === "string" && oneLine(name) ? oneLine(name).slice(0, 200) : fallback;
    return { path, name: shown, ...(typeof mime === "string" && mime ? { mime: oneLine(mime).slice(0, 100) } : {}) };
  });
}

function checkLinks(v: unknown): { links: CardLink[]; dropped: number } {
  if (v === undefined || v === null) return { links: [], dropped: 0 };
  if (!Array.isArray(v)) throw bad("links must be an array of { kind?, title?, url }");
  const links: CardLink[] = [];
  let dropped = 0;
  v.forEach((l, i) => {
    if (!l || typeof l !== "object") throw bad(`links[${i}] must be an object`);
    const { kind, title, url } = l as Record<string, unknown>;
    if (typeof url !== "string") throw bad(`links[${i}].url must be a string`);
    // Only a clean http(s) URL (no userinfo, no other protocol) is kept; anything else is dropped.
    const safe = sanitizeHttpUrl(url);
    if (!safe) {
      dropped++;
      return;
    }
    links.push({
      kind: typeof kind === "string" && oneLine(kind) ? oneLine(kind).slice(0, 32) : "link",
      title: typeof title === "string" && oneLine(title) ? oneLine(title).slice(0, 200) : safe,
      url: safe,
    });
  });
  return { links, dropped };
}

/** Builds the stored context: `決めること:` / `止まっているもの:` / `安心材料:` / `用語:` lines, then the raw context. */
export function composeContext(f: { context?: string; decide?: string; stopped?: string; reassurance?: string; before?: string; after?: string; terms: Term[] }): string {
  const lines: string[] = [];
  if (f.decide) lines.push(`決めること: ${f.decide}`);
  if (f.stopped) lines.push(`止まっているもの: ${f.stopped}`);
  if (f.reassurance) lines.push(`安心材料: ${f.reassurance}`);
  if (f.before) lines.push(`変更前: ${f.before}`);
  if (f.after) lines.push(`変更後: ${f.after}`);
  if (f.terms.length) lines.push(`用語: ${f.terms.map((t) => `${t.word}＝${t.note}`).join(" ／ ")}`);
  const raw = (f.context ?? "").trim();
  if (lines.length && raw) return `${lines.join("\n")}\n\n${raw}`;
  return lines.length ? lines.join("\n") : raw;
}

// ---------------------------------------------------------------------------
// onTimeout: what an unanswered ask does at its deadline
// ---------------------------------------------------------------------------

/** One recommended answer applied at the deadline. */
interface TimeoutPick {
  q: number;
  option: number;
  label: string;
  prompt: string;
}

/** What the deadline will actually do for these questions: the requested action, or "stop" and why not. */
export interface TimeoutPlan {
  action: TimeoutAction;
  requested: InboxOnTimeout;
  instead?: InboxTimeoutInstead;
  picks?: TimeoutPick[];
}

/**
 * Words that say an option cannot be undone, wherever the agent wrote them (label, detail, effect, why…).
 * Any match keeps the deadline from applying the option without the owner, even with `reversible: true`.
 * Japanese is matched with every space and line break taken out (「戻 せ ない」), English in lower case
 * with curly apostrophes straightened ("can’t"). A list of words always misses some phrasing, so the
 * deadline also needs an explicit `reversible: true` / `戻せる` (TIMEOUT_AUTO_APPLY "explicit_reversible").
 */
export const IRREVERSIBLE_JA = new RegExp(
  [
    // 取り消せない / 戻せません / もどせない / 消せない / やり直せない / 取り返せない / 元に戻せなくなります
    "(?:取り?消|取消|戻|もど|消|やり直|取り返)せ(?:ない|なく|ません|ず)",
    // 戻らない / 元に戻りません / 戻らなくなる
    "戻(?:らない|らなく|りません|らず)",
    // 取り消しはできません / 元に戻すことはできません / 後戻りできない / ロールバックできない / 復元できない / 取り消しができなくなる
    "(?:取り?消し?|取消し?|元に戻す?|戻す?|もどす?|やり直し?|後戻り|ロールバック|復元|復旧|回復|元通りに)(?:する|す)?(?:こと|方法)?(?:は|が|も)?(?:でき|出来)(?:ない|なく|ません|ず)",
    // 戻すことは不可能 / 取り消すのは不可能 / 復元することが不可能
    "(?:元に戻す|戻す|もどす|取り消す|取消す|復元する|復旧する|やり直す|ロールバックする)(?:こと|の)(?:は|が|も)?不可能",
    // やり直しはきかない / 後戻りは利かない
    "(?:やり直し|後戻り|取り返し|取り消し)(?:は|が|も)?(?:きか|効か|利か)(?:ない|なく|ず)",
    // 二度と復元されない / 二度と元に戻らない
    "二度と(?:元に戻|戻|もど|復元|復旧|回復|取り戻|取り消|やり直)",
    // 戻す方法はない / 取り消す方法がありません
    "(?:元に戻す|戻す|もどす|取り消す|復元する|やり直す)方法(?:は|が|も)?(?:ない|ありません|なし)",
    // 取り消し不能 / 復元は不可 / 復元不可
    // 後戻り不可 / 取り消し不可能
    "(?:取り?消し?|取消し?|復元|復旧|回復|ロールバック|後戻り|やり直し)(?:は|が)?(?:不可|不能)",
    "不可逆",
    // 取り返しがつかない / 取り返しのつかない / 取り返しが付かない
    "取り返し(?:が|の)?(?:つか|付か)(?:ない|なく|ず|ぬ)",
    // 永久に削除されます / 永久削除 / 完全に削除される
    "永久(?:に)?(?:削除|消去|消え|消し|失わ)",
    "完全に(?:削除|消去|消え|消し|失わ)",
    "完全(?:削除|消去)",
  ].join("|"),
);
export const IRREVERSIBLE_EN = new RegExp(
  [
    "\\birreversibl(?:e|y)\\b",
    // not reversible / isn't reversible / is not recoverable / not undoable
    "(?:\\bnot|n't) (?:reversible|recoverable|undoable|revertible|restorable)\\b",
    "\\birrevocabl(?:e|y)\\b",
    "\\bnon-?reversible\\b",
    // cannot be undone / can't be reverted / could not be undone / cannot undo / unable to restore
    "\\b(?:cannot|can't|can not|could not|couldn't|won't|will not|unable to|is not able to|isn't able to)(?: (?:easily|ever|really|safely))?(?: be)?(?: (?:easily|ever|safely))? (?:undone|undo|reverted|revert|restored|restore|reversed|reverse|rolled back|roll back|recovered|recover|retrieved|retrieve)\\b",
    // not be recoverable / never be undone
    "\\b(?:not|never) be (?:recoverable|undone|restored|reverted|recovered|reversed)\\b",
    "\\b(?:un|non-?)recoverable\\b",
    // permanently deletes / permanent deletion / permanently removed
    "\\bpermanent(?:ly)? (?:delet|remov|eras|destroy|wip)",
    // deletes permanently / removed permanently / is erased for good
    "\\b(?:delet|remov|eras|destroy|wip)\\w* (?:permanently|forever|for good)\\b",
    "\\bno (?:undo|way back|going back|way to (?:undo|revert|restore|recover|roll back|reverse))\\b",
    "\\bone-way\\b",
    "\\bone way door\\b",
  ].join("|"),
);

/** True when the text says it cannot be undone (IRREVERSIBLE_JA / IRREVERSIBLE_EN, after normalising). */
export function saysIrreversible(text: string): boolean {
  if (!text) return false;
  if (IRREVERSIBLE_JA.test(text.replace(/\s+/g, ""))) return true;
  const en = text.toLowerCase().replace(/[\u2018\u2019\u02BC\uFF07`´]/g, "'").replace(/\s+/g, " ");
  return IRREVERSIBLE_EN.test(en);
}

/**
 * Which recommended options the deadline may apply by itself.
 * - "explicit_reversible": only an option that says it can be undone (`reversible: true` / `戻せる`) and
 *   that nothing else says cannot be (reversible: false, the `戻せない` grammar, `why`, or words in any
 *   field). Anything else stops at the deadline: instead "irreversible" when something says it cannot be
 *   undone, "reversible_unconfirmed" when nothing says either way. The owner's decision (plan B).
 * - "unless_irreversible": any option except one that says it cannot be undone. Kept for comparison; a
 *   list of words always misses some phrasing.
 */
export type TimeoutAutoApply = "unless_irreversible" | "explicit_reversible";
export const TIMEOUT_AUTO_APPLY: TimeoutAutoApply = "explicit_reversible";

/** All the text an option shows, for the saysIrreversible check. */
function optionText(o: RawAskOption): string {
  const fields: unknown[] = [o.label, o.detail, o.effect, o.agentDoes, o.botDoes, o.youDo, o.why, ...COMPARE_KEYS.map((k) => o[k])];
  return fields.filter((v): v is string => typeof v === "string" && !!v.trim()).join("\n");
}

/**
 * How sure the server is that an option can be undone: "no" when anything says it cannot ("no" from
 * `reversible`, from the detail grammar, a `why`, or saysIrreversible anywhere; a later
 * `reversible: "unknown"` never overrides a "no"), "yes" when it says it can and nothing says otherwise,
 * else "unknown".
 */
export function optionReversibility(o: RawAskOption | undefined): Reversible {
  if (!o) return "unknown";
  // Deadline defaults must never stand in for explicit approval of a side effect.
  if (o.action && o.action.id !== "record_only") return "no";
  const parsed = parsePlainOption(o.detail).reversible;
  const declared = normalizeReversible(o.reversible);
  if (parsed === "no" || declared === "no") return "no";
  if (typeof o.why === "string" && o.why.trim()) return "no";
  if (saysIrreversible(optionText(o))) return "no";
  return parsed === "yes" || declared === "yes" ? "yes" : "unknown";
}

/**
 * The plan for a requested `onTimeout`. "renotify" sends one reminder push notification at the deadline
 * and keeps the card pending. "recommended" applies the recommended option of every question, but never
 * an option that cannot be undone (that needs the owner's hold) and never a guess: a question without an
 * explicit recommendation stops the card instead. Both fall back to "stop" and say why.
 */
export function timeoutPlan(requested: InboxOnTimeout, questions: readonly RawAskQuestion[], fallbackPrompt = "", policy: TimeoutAutoApply = TIMEOUT_AUTO_APPLY): TimeoutPlan {
  if (requested === "renotify") return { action: "renotify", requested };
  if (requested !== "recommended") return { action: requested, requested };
  const picks: TimeoutPick[] = [];
  // "Cannot be undone" on any question wins over "not confirmed" on another, so the warning names the real reason.
  let unconfirmed = false;
  let irreversible = false;
  for (const [q, question] of questions.entries()) {
    const option = question.recommended;
    const chosen = typeof option === "number" ? question.options?.[option] : undefined;
    if (typeof option !== "number" || !chosen || typeof chosen.label !== "string" || !chosen.label.trim()) {
      return { action: "stop", requested, instead: "no_recommendation" };
    }
    const reversible = optionReversibility(chosen);
    if (reversible === "no") irreversible = true;
    else if (policy === "explicit_reversible" && reversible !== "yes") unconfirmed = true;
    picks.push({ q, option, label: chosen.label.trim(), prompt: String(question.prompt ?? "").trim() || fallbackPrompt });
  }
  if (!picks.length) return { action: "stop", requested, instead: "no_recommendation" };
  if (irreversible) return { action: "stop", requested, instead: "irreversible" };
  if (unconfirmed) return { action: "stop", requested, instead: "reversible_unconfirmed" };
  return { action: "recommended", requested, picks };
}

/** The card's "if there is no reply" line for a stored ask (undefined when it keeps waiting). */
function cardTimeout(rec: StoredAsk): CardTimeout | undefined {
  const requested = storedOnTimeout(rec);
  if (!requested || typeof rec.expiresAt !== "number") return undefined;
  const plan = timeoutPlan(requested, rec.questions, rec.title);
  return {
    action: plan.action,
    ...(plan.picks ? { labels: plan.picks.map((p) => p.label) } : {}),
    ...(plan.instead === "renotify" || plan.instead === "irreversible" ? { instead: plan.instead } : {}),
  };
}

/**
 * How long after `expiresAt` a "recommended" default waits before it answers for the owner: the client's
 * 8 s undo window plus sending time. An answer the owner gave just before the deadline is still in that
 * window, and it wins. "stop" and "cancel" do not wait (withdrawing loses nothing the owner sent).
 */
export const INBOX_TIMEOUT_GRACE_MS = 10_000;

/**
 * When the server applies the ask's deadline default (undefined when it has none). Only a default that
 * really applies the recommended option waits INBOX_TIMEOUT_GRACE_MS; a "recommended" that stops instead
 * (irreversible, not confirmed reversible, no recommendation) is due at the deadline like "stop".
 */
export function defaultDueAt(rec: Pick<StoredAsk, "onTimeout" | "cancelOnExpiry" | "expiresAt" | "questions" | "title" | "renotifiedAt">): number | undefined {
  const requested = storedOnTimeout(rec);
  if (!requested || typeof rec.expiresAt !== "number") return undefined;
  if (requested === "renotify") return typeof rec.renotifiedAt === "number" ? undefined : rec.expiresAt;
  if (requested !== "recommended") return rec.expiresAt;
  return timeoutPlan(requested, rec.questions, rec.title).action === "recommended" ? rec.expiresAt + INBOX_TIMEOUT_GRACE_MS : rec.expiresAt;
}

/**
 * The 409 for an answer that arrived after the deadline default settled the ask, so the owner learns
 * what happened instead of a generic "left the queue": `expired_default` when the recommended option was
 * applied for them, `expired_stopped` when the card was stopped or withdrawn. Null for any other ask.
 */
export function expiredRejection(a: { status: string; itemNumber: number; resolution?: InboxResolution | null }): DispatchError | null {
  const r = a.resolution;
  if (a.status === "pending" || !r || r.reason !== "expired") return null;
  if (r.status === "answered") {
    const labels = (r.answers ?? []).map((x) => x.label).join(" / ");
    return new DispatchError("expired_default", `the deadline passed and the recommended option was applied (${labels}); your answer was not sent`, 409);
  }
  return new DispatchError("expired_stopped", "the deadline passed and the card was stopped; your answer was not sent", 409);
}

/** The ask's deadline default: `onTimeout`, or "cancel" for a legacy `cancelOnExpiry` record. */
function storedOnTimeout(rec: Pick<StoredAsk, "onTimeout" | "cancelOnExpiry" | "expiresAt">): InboxOnTimeout | undefined {
  if (typeof rec.expiresAt !== "number") return undefined;
  if (rec.onTimeout) return rec.onTimeout;
  return rec.cancelOnExpiry === true ? "cancel" : undefined;
}

function badTimeout(message: string): DispatchError {
  return new DispatchError("bad_on_timeout", message, 400);
}

/**
 * Validates `onTimeout` (and folds `cancelOnTimeout: true` into "cancel"). "recommended" is refused
 * (400) unless every question carries an explicit `recommended` that the card shows; a recommended
 * option that cannot be undone, and "renotify", are accepted with a warning and stop instead.
 * Without a deadline nothing happens by itself, so the value is dropped (with a warning if it was sent).
 */
function checkOnTimeout(v: unknown, cancelOnTimeout: boolean, questions: readonly RawAskQuestion[], links: readonly CardLink[], expiresAt: number | undefined, warnings: string[], erabo?: EraboBrief): InboxOnTimeout | undefined {
  let requested: InboxOnTimeout | undefined;
  if (v !== undefined && v !== null) {
    if (typeof v !== "string" || !(INBOX_ON_TIMEOUT_VALUES as readonly string[]).includes(v)) {
      throw badTimeout(`onTimeout must be one of ${INBOX_ON_TIMEOUT_VALUES.map((x) => `"${x}"`).join(", ")}`);
    }
    requested = v as InboxOnTimeout;
  }
  if (cancelOnTimeout) {
    if (requested !== undefined && requested !== "cancel") throw badTimeout(`cancelOnTimeout: true means onTimeout: "cancel"; it cannot be combined with onTimeout: "${requested}"`);
    // Legacy flag: same behaviour as before, no new warning.
    return expiresAt !== undefined ? "cancel" : undefined;
  }
  if (requested === undefined) return undefined;
  if (requested === "recommended") {
    if (!questions.length || questions.every((q) => !(q.options ?? []).length)) {
      throw badTimeout('onTimeout: "recommended" needs options with a recommended one; this card has no options');
    }
    const missing = questions.findIndex((q) => typeof q.recommended !== "number");
    if (missing >= 0) {
      const where = questions.length > 1 ? `questions[${missing}]` : "the question";
      throw badTimeout(`onTimeout: "recommended" needs an explicit recommended option on every question; ${where} has none (set recommended, or use onTimeout: "stop")`);
    }
    if (links.some((l) => l.kind === "creative-review")) {
      throw badTimeout('onTimeout: "recommended" cannot be used on a creative-review card: it shows no recommendation');
    }
    // An Erabo card that needs the owner's own pick (requireExplicit, preselect: false, a riskNote or an
    // option that is not reversible) must never be answered by the deadline.
    if (erabo?.requireExplicit) {
      throw badTimeout('onTimeout: "recommended" cannot be used on an Erabo card that needs the owner\'s own choice (requireExplicit, preselect: false, riskNote, or an option that is not reversible); use onTimeout: "stop"');
    }
  }
  if (expiresAt === undefined) {
    warnings.push(`onTimeout "${requested}" ignored: the card has no deadline (send expiresAt or timeoutSeconds)`);
    return undefined;
  }
  const plan = timeoutPlan(requested, questions);
  if (plan.instead === "irreversible") warnings.push('onTimeout "recommended": the recommended option cannot be undone, so it is never applied without the owner; the card stops at the deadline instead ("stop")');
  if (plan.instead === "reversible_unconfirmed") warnings.push('onTimeout "recommended": the recommended option does not say it can be undone (set reversible: true), so it is not applied without the owner; the card stops at the deadline instead ("stop")');
  return requested;
}

function checkPriority(v: unknown): InboxPriority | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !(INBOX_PRIORITIES as readonly string[]).includes(v)) {
    throw new DispatchError("bad_priority", `priority must be one of ${INBOX_PRIORITIES.map((x) => `"${x}"`).join(", ")}`, 400);
  }
  return v as InboxPriority;
}

/**
 * What makes two asks with the same idempotencyKey "the same question": everything the owner sees and
 * answers, except the deadline (a relative `timeoutSeconds` moves with every retry).
 */
function askFingerprint(a: Pick<NormalizedAsk, "title" | "context" | "questions" | "media" | "links" | "session" | "doneMeans" | "onTimeout" | "priority" | "erabo"> & { code?: CodeBlock[] }): string {
  const body = JSON.stringify([a.title, a.context, a.questions, a.media.map((m) => [m.path, m.name]), a.links, a.session ?? "", a.doneMeans, a.code ?? [], a.onTimeout ?? "", a.priority ?? "normal", a.erabo ?? null]);
  return createHash("sha256").update(body).digest("hex");
}

export interface NormalizedAsk {
  erabo?: EraboBrief;
  agent: string;
  title: string;
  context: string;
  decide?: string;
  stopped?: string;
  reassurance?: string;
  terms: Term[];
  questions: RawAskQuestion[];
  media: StoredMedia[];
  links: CardLink[];
  session?: string;
  doneMeans: string;
  code: CodeBlock[];
  expiresAt?: number;
  cancelOnExpiry?: boolean;
  onTimeout?: InboxOnTimeout;
  priority?: InboxPriority;
  idempotencyKey?: string;
  warnings: string[];
}

/** Validates `POST /api/inbox/asks`. Throws DispatchError(400) with a field-level message. */
export function normalizeAskInput(raw: unknown, defaultAgent = DEFAULT_AGENT_NAME, now: number = Date.now()): NormalizedAsk {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad("body must be a JSON object");
  try { validateAskKeys(raw); } catch { throw bad("Invalid or unsupported option action"); }
  let incoming;
  try { incoming = fromErabo(raw as Record<string, unknown>); }
  catch (err) { throw bad(err instanceof Error ? err.message : "Invalid Erabo chapter"); }
  const {ask:b, brief} = incoming;
  for (const forbidden of ["id", "cardId", "itemNumber"]) {
    if (forbidden in b) throw bad(`${forbidden} is assigned by the server and must not be sent`);
  }
  const title = optString(b.title, "title");
  if (!title || !oneLine(title)) throw bad("title is required (non-empty string)");
  const t = oneLine(title);
  if (t.length > INBOX_TITLE_MAX) throw bad(`title exceeds ${INBOX_TITLE_MAX} chars (put details in context)`);
  const context = optString(b.context, "context");
  const decideRaw = optString(b.decide, "decide");
  const stoppedRaw = optString(b.stopped, "stopped");
  const reassuranceRaw = optString(b.reassurance, "reassurance");
  const decide = decideRaw && oneLine(decideRaw) ? oneLine(decideRaw) : undefined;
  const stopped = stoppedRaw && oneLine(stoppedRaw) ? oneLine(stoppedRaw) : undefined;
  const reassurance = reassuranceRaw && oneLine(reassuranceRaw) ? oneLine(reassuranceRaw) : undefined;
  const terms = checkTerms(b.terms);
  const [before, after] = (["before", "after"] as const).map((k) => {
    const line = oneLine(optString(b[k], k) ?? "");
    if (line.length > INBOX_OPTION_FIELD_MAX) throw bad(`${k} exceeds ${INBOX_OPTION_FIELD_MAX} chars`);
    return line || undefined;
  });

  const hasSingle = b.question !== undefined || b.options !== undefined || b.recommended !== undefined || b.multi !== undefined;
  if (hasSingle && b.questions !== undefined) throw bad("send either question/options/recommended/multi or questions, not both");
  const questions: RawAskQuestion[] = [];
  if (b.questions !== undefined && b.questions !== null) {
    if (!Array.isArray(b.questions)) throw bad("questions must be an array of { prompt, options?, recommended?, multi? }");
    if (b.questions.length > INBOX_QUESTIONS_MAX) throw bad(`questions: at most ${INBOX_QUESTIONS_MAX} per card`);
    b.questions.forEach((q, i) => {
      if (!q || typeof q !== "object") throw bad(`questions[${i}] must be an object`);
      const r = q as Record<string, unknown>;
      if (typeof r.prompt !== "string" || !r.prompt.trim()) throw bad(`questions[${i}].prompt must be a non-empty string`);
      const options = checkOptions(r.options, `questions[${i}].options`);
      const recommended = checkRecommended(r.recommended, options.length, `questions[${i}].recommended`);
      const multi = checkMulti(r.multi, options.length, `questions[${i}].multi`);
      questions.push({ prompt: r.prompt.trim(), options, ...(recommended !== undefined ? { recommended } : {}), ...(multi ? { multi } : {}) });
    });
  } else if (hasSingle) {
    const prompt = optString(b.question, "question");
    const options = checkOptions(b.options, "options");
    const recommended = checkRecommended(b.recommended, options.length, "recommended");
    const multi = checkMulti(b.multi, options.length, "multi");
    // Options without a question: the card asks the decision itself (or the title).
    const p = (prompt ?? "").trim() || decide || t;
    questions.push({ prompt: p, options, ...(recommended !== undefined ? { recommended } : {}), ...(multi ? { multi } : {}) });
  }

  const media = checkMediaInput(b.media);
  const { links, dropped } = checkLinks(b.links);
  const warnings: string[] = [];
  if (dropped) warnings.push(`${dropped} link(s) dropped: only http(s) URLs without user:password are allowed`);
  const sessionRaw = optString(b.session, "session");
  const session = sessionRaw ? oneLine(sessionRaw).slice(0, INBOX_SESSION_MAX) : "";
  const doneMeans = optString(b.doneMeans, "doneMeans") ?? "";
  const agent = sanitizeAgentName(optString(b.agent, "agent"), defaultAgent);
  const code = checkCode(b.code);
  const expiresAt = checkExpiry(b.expiresAt, b.timeoutSeconds, now);
  if (b.cancelOnTimeout !== undefined && b.cancelOnTimeout !== null && typeof b.cancelOnTimeout !== "boolean") {
    throw bad("cancelOnTimeout must be a boolean");
  }
  const cancelOnExpiry = b.cancelOnTimeout === true && expiresAt !== undefined ? true : undefined;
  const onTimeout = checkOnTimeout(b.onTimeout, b.cancelOnTimeout === true, questions, links, expiresAt, warnings, brief);
  const priority = checkPriority(b.priority);
  const idempotencyKey = checkIdempotencyKey(b.idempotencyKey);
  return {
    agent,
    title: t,
    context: composeContext({ context, decide, stopped, reassurance, before, after, terms }),
    ...(brief ? {erabo: brief} : {}),
    ...(decide ? { decide } : {}),
    ...(stopped ? { stopped } : {}),
    ...(reassurance ? { reassurance } : {}),
    terms,
    questions,
    media,
    links,
    ...(session ? { session } : {}),
    doneMeans: doneMeans.trim(),
    code,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(cancelOnExpiry ? { cancelOnExpiry } : {}),
    ...(onTimeout ? { onTimeout } : {}),
    ...(priority ? { priority } : {}),
    ...(idempotencyKey ? { idempotencyKey } : {}),
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Card building
// ---------------------------------------------------------------------------

function overrideLayers(card: Card, rec: StoredAsk): void {
  // Structured fields win over any `決めること:` line inside the agent's raw context.
  if (rec.decide) {
    card.layers.decide = rec.decide;
    card.layers.plain = true;
  }
  if (rec.stopped) card.layers.stopped = rec.stopped;
  if (rec.reassurance) card.layers.reassurance = rec.reassurance;
  if (rec.terms.length) {
    const rest = card.layers.terms.filter((t) => !rec.terms.some((s) => s.word.toLowerCase() === t.word.toLowerCase()));
    card.layers.terms = [...rec.terms.map((t) => ({ ...t })), ...rest].slice(0, INBOX_TERMS_MAX);
  }
  // Agent-supplied blocks first, then fenced blocks found in the context.
  const parsed = parseLayers(rec.context, "").codeBlocks ?? [];
  const blocks = [...(rec.code ?? []).map((c) => ({ ...c })), ...parsed].slice(0, INBOX_CODE_MAX);
  if (blocks.length) card.layers.codeBlocks = blocks;
}

/** Builds the deck card for a stored ask. Media that fails the media policy is left off (attached: false). */
export function buildInboxCard(rec: StoredAsk, register: InboxRegister): { card: Card; attached: boolean[] } {
  const media: MediaAsset[] = [];
  const seenIds = new Set<string>();
  const attached = rec.media.map((m) => {
    const entry = register(m.path, m.name);
    if (!entry) return false;
    if (!seenIds.has(entry.id)) {
      seenIds.add(entry.id);
      media.push({ id: entry.id, kind: mediaKind(entry.mime), name: m.name, aspect: guessAspect(m.name, entry.mime), mime: entry.mime, url: `/api/media/${entry.id}`, bytes: entry.size });
    }
    return true;
  });
  const original = rec.context;
  const layers = { ...parseLayers(original, rec.title), original };
  const card: Card = {
    ...(rec.gateNotice?.length ? { gateNotice: [...rec.gateNotice] } : {}),
    id: `${CARD_PREFIX}${rec.id}`,
    source: "live",
    botName: rec.agent,
    itemNumber: rec.itemNumber,
    title: rec.title,
    gist: rec.decide ?? "",
    body: original,
    doneMeans: rec.doneMeans,
    mode: "fixed",
    question: "",
    choices: cloneMap(media.length ? FIXED_CHOICES : OPEN_CHOICES),
    media,
    links: rec.links.map((l) => ({ ...l })),
    status: "needs_you",
    kind: media.length ? "review" : "open",
    layers,
    questions: [],
    risk: { irreversible: false, suspected: false },
    eventId: rec.id,
  };
  overrideLayers(card, rec);
  const ask: RawAsk | null = rec.questions.length ? { context: original, questions: rec.questions } : null;
  applyAskToCard(card, ask, media.length > 0, original);
  overrideLayers(card, rec);
  if (!ask) card.question = card.layers.decide;
  if (rec.erabo) card.erabo = structuredClone(rec.erabo);
  if (rec.links.some(link => link.kind === "creative-review") || (rec.erabo && rec.questions[0]?.recommended===undefined)) {
    for (const choice of Object.values(card.choices)) if (choice) delete choice.recommended;
    for (const choice of Object.values(card.questions[0]?.choices ?? {})) if (choice) delete choice.recommended;
  }
  if (rec.practice === true) {
    card.practice = true;
    // The first row is selected by default. Neither drink is recommended.
    if (card.choices.right) delete card.choices.right.recommended;
  }
  if (rec.session) {
    card.chatTitle = rec.session;
    card.chatKind = "inbox";
  }
  card.createdAt = rec.createdAt;
  if (rec.priority) card.priority = rec.priority;
  if (typeof rec.expiresAt === "number" && Number.isFinite(rec.expiresAt)) {
    card.expiresAt = rec.expiresAt;
    const timeout = cardTimeout(rec);
    if (timeout) card.onTimeout = timeout;
  }
  return { card, attached };
}

// ---------------------------------------------------------------------------
// GenericInbox
// ---------------------------------------------------------------------------

/** Preserve the original option index and label even if a stored binding is corrupt. */
function sanitizeLoadedOption(o: RawAskOption): RawAskOption {
  if (o?.action === undefined) return o;
  const { action, ...option } = o;
  try { return { ...option, action: validateAction(action, true) }; }
  catch { return option; }
}

/** API view of one option: label, detail (composed from the structured fields when omitted) and the fields. */
function optionView(o: RawAskOption): InboxOptionView {
  const out: InboxOptionView = { label: String(o.label ?? "") };
  const structured = hasStructuredFields(o);
  const detail = o.detail ? o.detail : structured ? composeDetail(plainForOption(o)) : "";
  if (detail) out.detail = detail;
  if (o.effect) out.effect = o.effect;
  for (const key of COMPARE_KEYS) if (o[key]) out[key] = o[key];
  if (o.agentDoes ?? o.botDoes) out.agentDoes = (o.agentDoes ?? o.botDoes)!;
  if (o.youDo) out.youDo = o.youDo;
  const rev = normalizeReversible(o.reversible);
  if (rev) out.reversible = rev;
  if (o.why) out.why = o.why;
  if (o.action) out.action = structuredClone(o.action);
  if (o.wake) out.wake = o.wake;
  if (o.onSelect) out.onSelect = o.onSelect;
  return out;
}

export function isInboxCardId(cardId: unknown): cardId is string {
  return typeof cardId === "string" && cardId.startsWith(CARD_PREFIX);
}

export function isInboxId(id: string): boolean {
  return ID_RE.test(id);
}

type Waiter = () => void;

/**
 * Sanitizes a persisted `resolution` loaded from `inbox.json`:
 * - Explicitly strips non-array `answers` so corrupted records never crash history / MCP readers.
 * - Filters `answers` entries to plain objects and removes falsy/invalid/empty `attachments`.
 * - Rewrites valid attachment URLs to the Bearer-protected `/api/inbox/attachments/<id>` route.
 */
function sanitizeLoadedResolution(raw: unknown): InboxResolution | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const {
    answers: rawAnswers,
    comment: rawComment,
    clarify: rawClarify,
    handling: rawHandling,
    actionOutcome: rawAction,
    wakeTriggered: rawWake,
    onSelect: rawOnSelect,
    readBackAt: rawReadBackAt,
    ...rest
  } = raw as Record<string, unknown>;
  const out: Record<string, unknown> = { ...rest };
  if (typeof rawHandling === "string" && (RESOLUTION_HANDLINGS as readonly string[]).includes(rawHandling)) {
    out.handling = rawHandling as ResolutionHandling;
  }
  const outcome = cleanActionOutcome(rawAction);
  if (outcome) {
    out.actionOutcome = outcome;
    out.wakeTriggered = outcome.status !== "executed";
  } else if (rawWake === true && out.handling === "action_required") {
    out.wakeTriggered = true;
  }
  if (typeof rawOnSelect === "string" && (OPTION_ON_SELECT_VALUES as readonly string[]).includes(rawOnSelect)) {
    out.onSelect = rawOnSelect as OptionOnSelect;
  }
  if (rawReadBackAt === null || (typeof rawReadBackAt === "number" && Number.isFinite(rawReadBackAt))) {
    out.readBackAt = rawReadBackAt;
  }

  for (const [key, value] of [["comment", rawComment], ["clarify", rawClarify]] as const) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const { attachments, ...fields } = value as Record<string, unknown>;
    const safe = sanitizeAttachmentList(attachments, undefined, "/api/inbox/attachments");
    out[key] = safe.length ? { ...fields, attachments: safe } : fields;
  }

  if (Array.isArray(rawAnswers)) {
    const cleanedAnswers: InboxAnswer[] = [];
    for (const entry of rawAnswers) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const { attachments: rawAtts, ...ansRest } = entry as Record<string, unknown>;
      if (rawAtts !== undefined) {
        const safe = sanitizeAttachmentList(rawAtts, undefined, "/api/inbox/attachments");
        cleanedAnswers.push((safe.length ? { ...ansRest, attachments: safe } : ansRest) as unknown as InboxAnswer);
      } else {
        cleanedAnswers.push(ansRest as unknown as InboxAnswer);
      }
    }
    out.answers = cleanedAnswers;
  }

  return out as unknown as InboxResolution;
}

/** Projects a resolution for agent-facing Inbox API / MCP responses (Bearer `/api/inbox/attachments/<id>`). */
function agentResolutionView(res: InboxResolution | undefined): InboxResolution | null {
  if (!res) return null;
  return sanitizeLoadedResolution(res) ?? null;
}

export class GenericInbox {
  readonly storePath: string | null;
  private asks = new Map<string, StoredAsk>();
  /** Built cards of pending asks (media registered once per process). */
  private cards = new Map<string, { card: Card; attached: boolean[] }>();
  private waiters = new Map<string, Set<Waiter>>();
  private listeners = new Set<(e: InboxChange) => void>();
  private nextItemNumber = 1;
  /**
   * True when the store file could not be read AND could not be moved aside. Every write is then
   * refused (503 store_readonly) so the unreadable file is never overwritten with an empty store.
   */
  storeReadOnly = false;
  private register: InboxRegister;
  private log: (msg: string) => void;
  private now: () => number;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private sweepBackoffBaseMs: number;
  private sweepBackoffMaxMs: number;
  private sweepFailureBackoffMs = 0;
  private sweepBackoffUntil = 0;
  private sweeping = false;
  private readonly actionRunners: ActionRunners;

  constructor(opts: GenericInboxOptions) {
    this.storePath = resolveInboxStorePath(opts.storePath);
    this.register = opts.register;
    this.actionRunners = opts.actionRunners ?? { orca: args => runBounded([envValue("ORCA_BIN") || "orca", ...args], 20_000) };
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? Date.now;
    this.sweepBackoffBaseMs =
      typeof opts.sweepBackoffBaseMs === "number" && Number.isFinite(opts.sweepBackoffBaseMs) && opts.sweepBackoffBaseMs >= 10
        ? Math.floor(opts.sweepBackoffBaseMs)
        : INBOX_SWEEP_BACKOFF_BASE_MS;
    this.sweepBackoffMaxMs =
      typeof opts.sweepBackoffMaxMs === "number" && Number.isFinite(opts.sweepBackoffMaxMs) && opts.sweepBackoffMaxMs >= this.sweepBackoffBaseMs
        ? Math.floor(opts.sweepBackoffMaxMs)
        : Math.max(this.sweepBackoffBaseMs, INBOX_SWEEP_BACKOFF_MAX_MS);
    this.load();
  }

  /** Stops the background expiry timer (tests / graceful shutdown). */
  dispose(): void {
    this.clearExpiryTimer();
  }

  private clearExpiryTimer(): void {
    if (this.expiryTimer !== null) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
  }

  /** Arms a single unref'd timer for the next-nearest pending ask that has a deadline default (onTimeout / cancelOnExpiry). */
  private armExpiryTimer(): void {
    this.clearExpiryTimer();
    if (this.storeReadOnly) return;
    let earliest = Number.POSITIVE_INFINITY;
    for (const a of this.asks.values()) {
      const due = a.status === "pending" && !a.actionPending ? defaultDueAt(a) : undefined;
      if (due !== undefined && due < earliest) earliest = due;
    }
    if (!Number.isFinite(earliest)) return;
    const now = this.now();
    const MAX_DELAY_MS = 2_147_483_647;
    const rawDelay = Math.max(earliest - now, this.sweepBackoffUntil - now);
    // Add a 5 ms cushion/floor so OS timer jitter never wakes 1 ms early and double-fires.
    const delay = Math.min(MAX_DELAY_MS, Math.max(5, rawDelay > 0 ? rawDelay + 5 : 5));
    const timer = setTimeout(() => {
      this.expiryTimer = null;
      this.sweepExpired();
      this.armExpiryTimer();
    }, delay);
    if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
      timer.unref();
    }
    this.expiryTimer = timer;
  }

  /**
   * Settles every pending ask with a deadline default (`onTimeout`, or legacy `cancelOnExpiry: true`)
   * whose deadline default is due (`expiresAt`; "recommended" INBOX_TIMEOUT_GRACE_MS later, so a last-moment
   * answer still in the owner's undo window wins): "stop" / "cancel" withdraw it (status cancelled), "recommended"
   * answers it with the recommended options (status answered, via "default"). The resolution carries
   * reason "expired" and appliedDefault. Persists atomically, wakes all waiters, and emits ask_resolved.
   * On store write failure, applies exponential backoff (1s -> 60s) for every kind of default, so neither
   * the background timer nor read paths spin against a failing disk. Asks without a default keep waiting.
   */
  sweepExpired(now = this.now()): number {
    if (this.sweeping) return 0;
    if (this.storeReadOnly) return 0;
    if (this.sweepBackoffUntil > now) return 0;
    const expired: StoredAsk[] = [];
    for (const a of this.asks.values()) {
      const due = a.status === "pending" && !a.actionPending ? defaultDueAt(a) : undefined;
      if (due !== undefined && now >= due) expired.push(a);
    }
    if (expired.length === 0) {
      if (this.sweepFailureBackoffMs > 0) {
        this.sweepFailureBackoffMs = 0;
        this.sweepBackoffUntil = 0;
      }
      return 0;
    }
    let count = 0;
    let failed = false;
    this.sweeping = true;
    try {
      for (const rec of expired) {
        if (rec.status !== "pending") continue;
        try {
          if (storedOnTimeout(rec) === "renotify") {
            if (typeof rec.renotifiedAt === "number") continue;
            const prevUpdatedAt = rec.updatedAt;
            rec.renotifiedAt = now;
            rec.updatedAt = now;
            try {
              this.persist();
            } catch (e) {
              delete rec.renotifiedAt;
              rec.updatedAt = prevUpdatedAt;
              throw e;
            }
            this.emit({
              type: "ask_renotify",
              askId: rec.id,
              cardId: `${CARD_PREFIX}${rec.id}`,
              agent: rec.agent,
              itemNumber: rec.itemNumber,
              title: rec.title,
              ...(rec.priority ? { priority: rec.priority } : {}),
            });
            count++;
            continue;
          }
          this.settle(rec, this.expiredResolution(rec, now));
          count++;
        } catch (e) {
          failed = true;
          this.sweepFailureBackoffMs = this.sweepFailureBackoffMs
            ? Math.min(this.sweepFailureBackoffMs * 2, this.sweepBackoffMaxMs)
            : this.sweepBackoffBaseMs;
          this.sweepBackoffUntil = now + this.sweepFailureBackoffMs;
          this.log(
            `[inbox] expiry sweep failed for #${rec.itemNumber} (backing off ${this.sweepFailureBackoffMs}ms): ${(e as Error).message.slice(0, 120)}`,
          );
          break;
        }
      }
      if (!failed) {
        this.sweepFailureBackoffMs = 0;
        this.sweepBackoffUntil = 0;
      }
    } finally {
      this.sweeping = false;
      // Re-arm for the next-nearest expiry (or the backoff deadline) on every exit path, including an
      // unexpected throw, so a settled or failed sweep never leaves remaining asks without a timer.
      if (count > 0 || failed) this.armExpiryTimer();
    }
    return count;
  }

  /** The resolution of an ask whose deadline passed unanswered: its `onTimeout` default, applied. */
  private expiredResolution(rec: StoredAsk, now: number): InboxResolution {
    const requested = storedOnTimeout(rec) ?? "stop";
    const plan = timeoutPlan(requested, rec.questions, rec.title);
    const applied = { action: plan.action, requested, ...(plan.instead ? { instead: plan.instead } : {}) };
    if (plan.action === "recommended" && plan.picks) {
      const answers = plan.picks.map(({ q, option, label, prompt }): InboxAnswer => {
        const original = rec.erabo?.options[option];
        return {
          q,
          prompt,
          option,
          label,
          kind: "reply",
          ...(original && rec.erabo ? { erabo: { questionId: rec.erabo.questionId, optionId: original.id } } : {}),
        };
      });
      const lines = answers.map((a) => (answers.length > 1 ? `${a.q + 1}. ${a.prompt} → ${a.label}` : `→ ${a.label}`));
      return {
        status: "answered",
        summary: `期限切れ: オーナーの返事がなかったため、既定どおり推奨案で進めます（オーナーは未回答）。\n${lines.join("\n")}`,
        answers,
        note: null,
        held: false,
        via: "default",
        reason: "expired",
        appliedDefault: { ...applied, answers: answers.map((a) => ({ ...a })) },
        handling: "action_required",
        readBackAt: null,
        answeredAt: now,
      };
    }
    if (plan.action === "cancel") {
      return { status: "cancelled", summary: "期限切れにより自動的に取り下げられました（オーナーは未回答）。", reason: "expired", appliedDefault: applied, handling: "action_required", readBackAt: null, answeredAt: now };
    }
    const why =
      plan.instead === "irreversible"
        ? "推奨案は取り消せない操作なので、オーナーなしでは選びませんでした。"
        : plan.instead === "renotify"
          ? "再通知はまだ使えないため、止めました。"
          : plan.instead === "no_recommendation"
            ? "推奨案が無いため、止めました。"
            : plan.instead === "reversible_unconfirmed"
              ? "推奨案が取り消せる操作か確かめられないため、オーナーなしでは選びませんでした。"
              : "";
    return {
      status: "cancelled",
      summary: `期限切れ: オーナーの返事がなかったため、カードを下げました（オーナーは未回答）。既定どおり、この件は止めてください。${why}`,
      reason: "expired",
      appliedDefault: applied,
      handling: "action_required",
      readBackAt: null,
      answeredAt: now,
    };
  }

  // ---- persistence ---------------------------------------------------------

  private load(): void {
    if (!this.storePath || !existsSync(this.storePath)) return;
    let data: { v?: number; nextItemNumber?: number; asks?: StoredAsk[] };
    try {
      if (lstatSync(this.storePath).isSymbolicLink()) throw new Error("store is a symlink");
      const parsed = JSON.parse(readFileSync(this.storePath, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("store root must be a JSON object");
      data = parsed;
    } catch (e) {
      // Never overwrite a store we cannot read: move it aside and start empty.
      const aside = `${this.storePath}.unreadable-${this.now()}`;
      try {
        renameSync(this.storePath, aside);
      } catch {
        // Could not move it aside either: serve reads from memory, refuse every write.
        this.storeReadOnly = true;
        this.log(`[inbox] store unreadable (${(e as Error).message.slice(0, 120)}) and could not be moved aside; inbox is read-only`);
        return;
      }
      this.log(`[inbox] store unreadable (${(e as Error).message.slice(0, 120)}); moved aside`);
      return;
    }
    let maxItem = 0;
    for (const rec of Array.isArray(data.asks) ? data.asks : []) {
      if (!rec || typeof rec !== "object" || !ID_RE.test(String(rec.id)) || !Number.isInteger(rec.itemNumber) || rec.itemNumber <= 0) continue;
      if (typeof rec.title !== "string" || typeof rec.agent !== "string") continue;
      const fixed: StoredAsk = {
        ...rec,
        agent: sanitizeAgentName(rec.agent),
        authAgentKey: typeof rec.authAgentKey === "string" ? normalizeAgentKey(rec.authAgentKey).slice(0, AGENT_IDENTITY_KEY_MAX) || undefined : undefined,
        terms: Array.isArray(rec.terms) ? rec.terms : [],
        // `multi` survives only as `true` (never trust the file more than a request).
        questions: Array.isArray(rec.questions)
          ? rec.questions.slice(0, INBOX_QUESTIONS_MAX).map((q) => {
              if (!q || typeof q !== "object") return q;
              const { multi, ...rest } = q;
              if (Array.isArray(q.options)) rest.options = q.options.map(sanitizeLoadedOption);
              if (multi === true) return { ...rest, multi };
              return rest;
            })
          : [],
        media: Array.isArray(rec.media) ? rec.media.filter((m) => m && typeof m.path === "string") : [],
        // Links are re-sanitized: the file is ours, but never trust it more than a request.
        links: Array.isArray(rec.links) ? rec.links.flatMap((l) => (l && typeof l.url === "string" && sanitizeHttpUrl(l.url) ? [{ kind: String(l.kind ?? "link"), title: String(l.title ?? ""), url: sanitizeHttpUrl(l.url)! }] : [])) : [],
        context: String(rec.context ?? ""),
        doneMeans: String(rec.doneMeans ?? ""),
        code: Array.isArray(rec.code) ? rec.code.filter((c) => c && typeof c.content === "string").slice(0, INBOX_CODE_MAX).map((c) => ({ ...(typeof c.label === "string" ? { label: c.label.slice(0, CODE_LABEL_MAX) } : {}), ...(typeof c.lang === "string" && CODE_LANG_RE.test(c.lang) ? { lang: c.lang } : {}), content: clipCode(c.content) })) : undefined,
        expiresAt: typeof rec.expiresAt === "number" && Number.isFinite(rec.expiresAt) ? rec.expiresAt : undefined,
        cancelOnExpiry:
          rec.cancelOnExpiry === true && typeof rec.expiresAt === "number" && Number.isFinite(rec.expiresAt) ? true : undefined,
        onTimeout:
          typeof rec.onTimeout === "string" && INBOX_ON_TIMEOUT_VALUES.includes(rec.onTimeout) && typeof rec.expiresAt === "number" && Number.isFinite(rec.expiresAt)
            ? rec.onTimeout
            : undefined,
        renotifiedAt: typeof rec.renotifiedAt === "number" && Number.isFinite(rec.renotifiedAt) ? rec.renotifiedAt : undefined,
        priority: typeof rec.priority === "string" && (INBOX_PRIORITIES as readonly string[]).includes(rec.priority) ? (rec.priority as InboxPriority) : undefined,
        idempotencyKey:
          typeof rec.idempotencyKey === "string" &&
          rec.idempotencyKey.trim().length >= 1 &&
          rec.idempotencyKey.trim().length <= INBOX_IDEMPOTENCY_KEY_MAX &&
          !/[\u0000-\u001f\u007f-\u009f]/.test(rec.idempotencyKey.trim())
            ? rec.idempotencyKey.trim()
            : undefined,
        status: (["pending", "answered", "clarify", "comment", "cancelled"] as const).includes(rec.status) ? rec.status : "cancelled",
        ...(sanitizeLoadedResolution(rec.resolution) ? { resolution: sanitizeLoadedResolution(rec.resolution)! } : {}),
        snapshot: sanitizeSnapshot(rec.snapshot),
        gateNotice: Array.isArray(rec.gateNotice) ? GATE_RULES.filter((r) => rec.gateNotice!.includes(r)) : undefined,
      };
      if (fixed.status === "pending" && fixed.actionPending) {
        // The process stopped after reserving this ask. Report uncertainty, never execute twice.
        const saved = sanitizeLoadedResolution(fixed.actionPending);
        if (saved?.actionOutcome && saved.status === "answered") {
          fixed.status = "answered";
          fixed.resolution = saved;
          fixed.updatedAt = saved.answeredAt;
        } else fixed.status = "cancelled";
      }
      delete fixed.actionPending;
      this.asks.set(fixed.id, fixed);
      maxItem = Math.max(maxItem, fixed.itemNumber);
    }
    // Monotonic: never reuse an item number, even after the asks that used it were pruned.
    const stored = Number(data.nextItemNumber);
    this.nextItemNumber = Math.max(Number.isInteger(stored) && stored > 0 ? stored : 1, maxItem + 1);
    // Re-register media of pending asks so /api/media/:id keeps working after a restart.
    for (const rec of this.asks.values()) if (rec.status === "pending") this.cards.set(rec.id, buildInboxCard(rec, this.register));
    // Apply the deadline default of any ask that expired while the server was down, then arm the next expiry timer.
    this.sweepExpired();
    this.armExpiryTimer();
  }

  private assertWritable(): void {
    if (this.storeReadOnly) throw new DispatchError("store_readonly", "the inbox store could not be read or moved aside; fix or remove it, then restart SwipeDuck", 503);
  }

  /**
   * Writes the store. Pruned asks leave memory only after the write succeeded; a failed write throws
   * DispatchError(store_write_failed, 503) and the caller rolls its own change back.
   */
  private persist(): void {
    const drop = this.pruneCandidates();
    if (this.storePath) {
      const asks = [...this.asks.values()].filter((a) => !drop.has(a.id));
      const body = JSON.stringify({ v: STORE_VERSION, nextItemNumber: this.nextItemNumber, asks }, null, 1);
      try {
        writeFileAtomic(this.storePath, body + "\n");
      } catch (e) {
        this.log(`[inbox] store write failed: ${(e as Error).message.slice(0, 120)}`);
        throw new DispatchError("store_write_failed", "the inbox store could not be written; nothing was changed", 503);
      }
    }
    for (const id of drop) this.asks.delete(id);
  }

  private pruneCandidates(): Set<string> {
    const settled = [...this.asks.values()].filter((a) => a.status !== "pending");
    if (settled.length <= INBOX_SETTLED_KEEP) return new Set();
    settled.sort((a, b) => a.updatedAt - b.updatedAt || a.itemNumber - b.itemNumber);
    return new Set(settled.slice(0, settled.length - INBOX_SETTLED_KEEP).map((a) => a.id));
  }

  /** Subscribes to ask_created / ask_resolved. Returns the unsubscribe function. */
  onChange(cb: (e: InboxChange) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private emit(e: InboxChange): void {
    for (const cb of [...this.listeners]) {
      try {
        cb(e);
      } catch (err) {
        this.log(`[inbox] change listener failed: ${(err as Error).message.slice(0, 120)}`);
      }
    }
  }

  // ---- views ---------------------------------------------------------------

  private view(rec: StoredAsk): InboxAskView {
    const attached = this.cards.get(rec.id)?.attached;
    return {
      id: rec.id,
      cardId: `${CARD_PREFIX}${rec.id}`,
      itemNumber: rec.itemNumber,
      agent: rec.agent,
      title: rec.title,
      status: rec.status,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      questions: rec.questions.map((q) => ({
        prompt: String(q.prompt ?? ""),
        options: (q.options ?? []).map((o) => optionView(o)),
        ...(q.recommended !== undefined ? { recommended: q.recommended } : {}),
        ...(q.multi === true ? { multi: true as const } : {}),
      })),
      // Pending: whether each file passed the media policy. Settled: no longer served.
      media: rec.media.map((m, i) => ({ name: m.name, attached: rec.status === "pending" && attached?.[i] === true })),
      links: rec.links.map((l) => ({ ...l })),
      ...(rec.session ? { session: rec.session } : {}),
      ...(typeof rec.expiresAt === "number" ? { expiresAt: rec.expiresAt } : {}),
      ...(rec.cancelOnExpiry ? { cancelOnExpiry: true } : {}),
      ...(storedOnTimeout(rec) ? { onTimeout: storedOnTimeout(rec) } : {}),
      ...(rec.status === "pending" && defaultDueAt(rec) !== undefined ? { defaultAt: defaultDueAt(rec) } : {}),
      ...(typeof rec.renotifiedAt === "number" ? { renotifiedAt: rec.renotifiedAt } : {}),
      ...(rec.priority ? { priority: rec.priority } : {}),
      ...(rec.idempotencyKey ? { idempotencyKey: rec.idempotencyKey } : {}),
      resolution: agentResolutionView(rec.resolution),
    };
  }

  get pendingCount(): number {
    this.sweepExpired();
    let n = 0;
    for (const a of this.asks.values()) if (a.status === "pending") n++;
    return n;
  }

  /** Count of pending asks matching optional priority/mute filters (for notification badge and waiting summary). */
  eligiblePendingCount(filter?: { excludeLowPriority?: boolean; isMuted?: (agent: string) => boolean }): number {
    this.sweepExpired();
    let n = 0;
    for (const a of this.asks.values()) {
      if (a.status !== "pending") continue;
      if (filter?.excludeLowPriority && a.priority === "low") continue;
      if (filter?.isMuted && filter.isMuted(a.agent)) continue;
      n++;
    }
    return n;
  }

  /** Priority of an ask ("normal" when unset or unknown). */
  priorityOf(id: string): InboxPriority {
    const rec = ID_RE.test(id) ? this.asks.get(id) : undefined;
    return rec?.priority ?? "normal";
  }

  /** Oldest `createdAt` among pending asks matching the optional notification filter. */
  oldestPendingAt(filter?: { excludeLowPriority?: boolean; isMuted?: (agent: string) => boolean }): number | undefined {
    this.sweepExpired();
    let oldest: number | undefined;
    for (const a of this.asks.values()) {
      if (a.status !== "pending") continue;
      if (filter?.excludeLowPriority && a.priority === "low") continue;
      if (filter?.isMuted?.(a.agent)) continue;
      if (oldest === undefined || a.createdAt < oldest) oldest = a.createdAt;
    }
    return oldest;
  }

  get(id: string): InboxAskView | null {
    this.sweepExpired();
    const rec = ID_RE.test(id) ? this.asks.get(id) : undefined;
    return rec ? this.view(rec) : null;
  }

  /**
   * Marks settled asks as read back by an agent (sets `resolution.readBackAt` once on the first read).
   * Safe on read-only stores / disk write failures: never throws to fail a GET read path.
   */
  markReadBack(ids: readonly string[], at = this.now()): { newlyRead: number; newlyReadRecordOnly: number; newlyReadAsks: InboxAskView[] } {
    let newlyRead = 0;
    let newlyReadRecordOnly = 0;
    const changed: StoredAsk[] = [];
    for (const id of ids) {
      if (!ID_RE.test(id)) continue;
      const rec = this.asks.get(id);
      if (!rec || rec.status === "pending" || !rec.resolution) continue;
      if (typeof rec.resolution.readBackAt === "number" && Number.isFinite(rec.resolution.readBackAt)) continue;
      rec.resolution.readBackAt = at;
      newlyRead++;
      if (rec.resolution.handling === "record_only") newlyReadRecordOnly++;
      changed.push(rec);
    }
    if (changed.length > 0 && !this.storeReadOnly) {
      try {
        this.persist();
      } catch {
        /* Read paths never fail because of a best-effort readBackAt flush. */
      }
    }
    return { newlyRead, newlyReadRecordOnly, newlyReadAsks: changed.map((r) => this.view(r)) };
  }

  /** Bounded original-card snapshot for a settled inbox ask (saved at settle time, or rebuilt from stored fields). */
  getHistorySnapshot(id: string): HistoryCardSnapshot | null {
    this.sweepExpired();
    const rec = ID_RE.test(id) ? this.asks.get(id) : undefined;
    if (!rec || rec.status === "pending") return null;
    const saved = sanitizeSnapshot(rec.snapshot);
    if (saved) return saved;
    return buildInboxSnapshotFromStored(rec) ?? null;
  }

  /** Built card for a pending ask, if present. Copy: callers may annotate it. */
  card(id: string): Card | null {
    this.sweepExpired();
    const built = ID_RE.test(id) ? this.cards.get(id) : undefined;
    return built ? structuredClone(built.card) : null;
  }

  list(status: InboxListStatus = "pending"): InboxAskView[] {
    return this.query({ status, order: "oldest" });
  }

  /** Pending ask count scoped strictly to one normalized agentKey (used by U5+U7 GET /api/inbox/health). */
  pendingCountForAgent(agentKey: string): number {
    this.sweepExpired();
    const norm = normalizeAgentKey(agentKey);
    if (!norm) return 0;
    let n = 0;
    for (const a of this.asks.values()) {
      if (a.status === "pending" && normalizeAgentKey(a.agent) === norm) n++;
    }
    return n;
  }

  /** Filtered list of asks for GET /api/inbox/asks and MCP list_asks. */
  query(opts: InboxListOptions = {}): InboxAskView[] {
    this.sweepExpired();
    const status = opts.status ?? "pending";
    const sessionNeedle = typeof opts.session === "string" ? opts.session.trim().toLowerCase() : "";
    const agentNeedle = typeof opts.agent === "string" ? normalizeAgentKey(opts.agent) : "";
    const exactAgentKey = typeof opts.exactAgent === "string" ? normalizeAgentKey(opts.exactAgent) : "";
    const order = opts.order ?? "newest";
    const matched = [...this.asks.values()].filter((a) => {
      if (status === "pending" && a.status !== "pending") return false;
      if (status === "answered" && a.status !== "answered" && a.status !== "clarify" && a.status !== "comment") return false;
      if (status === "cancelled" && a.status !== "cancelled") return false;
      if (sessionNeedle && !(a.session ?? "").toLowerCase().includes(sessionNeedle)) return false;
      if (exactAgentKey && normalizeAgentKey(a.agent) !== exactAgentKey) return false;
      if (agentNeedle && !normalizeAgentKey(a.agent).includes(agentNeedle)) return false;
      return true;
    });
    if (order === "oldest") {
      matched.sort((a, b) => a.itemNumber - b.itemNumber);
    } else {
      matched.sort((a, b) => b.createdAt - a.createdAt || b.itemNumber - a.itemNumber);
    }
    const sliced =
      typeof opts.limit === "number" && Number.isFinite(opts.limit)
        ? matched.slice(0, Math.min(Math.max(1, Math.floor(opts.limit)), INBOX_LIST_LIMIT_MAX))
        : matched;
    return sliced.map((a) => this.view(a));
  }

  /** Finds the newest non-cancelled ask matching `(idempotencyKey, agent)` (same agent identity; cancelled asks never block re-creation). */
  private findActiveByIdempotencyKey(key: string, agent: string): StoredAsk | undefined {
    this.sweepExpired();
    const normAgent = normalizeAgentKey(agent);
    let found: StoredAsk | undefined;
    for (const a of this.asks.values()) {
      if (a.idempotencyKey === key && normalizeAgentKey(a.agent) === normAgent && a.status !== "cancelled") {
        if (!found || a.itemNumber > found.itemNumber) found = a;
      }
    }
    return found;
  }

  /** Cards of every pending ask, oldest first. Copies: callers may annotate them. */
  pendingCards(): Card[] {
    this.sweepExpired();
    return [...this.asks.values()]
      .filter((a) => a.status === "pending")
      .sort((a, b) => a.itemNumber - b.itemNumber)
      .flatMap((a) => {
        let built = this.cards.get(a.id);
        if (!built) {
          built = buildInboxCard(a, this.register);
          this.cards.set(a.id, built);
        }
        return [structuredClone(built.card)];
      });
  }

  /** One rail entry per agent that has pending cards (Needs you). */
  bots(): BotStatus[] {
    this.sweepExpired();
    const counts = new Map<string, number>();
    for (const a of [...this.asks.values()].sort((x, y) => x.itemNumber - y.itemNumber)) {
      if (a.status === "pending") counts.set(a.agent, (counts.get(a.agent) ?? 0) + 1);
    }
    return [...counts].map(([name, n]) => ({
      id: `inbox:${name}`,
      name,
      paused: false,
      chats: 0,
      needsYou: n,
      inProgress: 0,
      led: "needs-you" as const,
      selfWorking: false,
      workerCount: 0,
      workers: [],
    }));
  }

  // ---- create / cancel -----------------------------------------------------

  /**
   * `check` runs on a valid, new ask right before it is stored (never for an idempotent replay). It may
   * throw to refuse the ask, or return the question-gate rules to show as a notice on the card.
   */
  create(
    raw: unknown,
    defaultAgent?: string,
    practice = false,
    check?: (ask: NormalizedAsk) => GateRule[] | undefined,
    authAgentKey?: string,
  ): { ask: InboxAskView; warnings: string[]; deduplicated: boolean } {
    const n = normalizeAskInput(raw, defaultAgent, this.now());
    if (n.idempotencyKey) {
      const existing = this.findActiveByIdempotencyKey(n.idempotencyKey, n.agent);
      if (existing) {
        // Same key, different question: never a second card (compatibility), but say so instead of a silent 200.
        const differs = askFingerprint(n) !== askFingerprint({ ...existing, onTimeout: storedOnTimeout(existing) });
        const warnings = differs
          ? [`idempotencyKey matched ask #${existing.itemNumber} (${existing.status}) whose content differs; the existing ask was returned and this content was not used (send a new idempotencyKey for a different question)`]
          : [];
        return { ask: this.view(existing), warnings, deduplicated: true };
      }
    }
    this.assertWritable();
    if (this.pendingCount >= INBOX_PENDING_MAX) {
      throw new DispatchError("inbox_full", `the inbox already holds ${INBOX_PENDING_MAX} pending asks; cancel or wait for answers first`, 429);
    }
    const gateNotice = check?.(n);
    let id = randomBytes(12).toString("hex");
    while (this.asks.has(id)) id = randomBytes(12).toString("hex");
    const at = this.now();
    const prevItemNumber = this.nextItemNumber;
    const rec: StoredAsk = {
      id,
      ...(practice ? { practice: true as const } : {}),
      ...(gateNotice?.length ? { gateNotice: [...gateNotice] } : {}),
      itemNumber: this.nextItemNumber++,
      agent: n.agent,
      ...(authAgentKey ? { authAgentKey } : {}),
      title: n.title,
      context: n.context,
      ...(n.erabo ? {erabo:n.erabo} : {}),
      ...(n.decide ? { decide: n.decide } : {}),
      ...(n.stopped ? { stopped: n.stopped } : {}),
      ...(n.reassurance ? { reassurance: n.reassurance } : {}),
      terms: n.terms,
      questions: n.questions,
      media: n.media,
      links: n.links,
      ...(n.session ? { session: n.session } : {}),
      doneMeans: n.doneMeans,
      ...(n.code.length ? { code: n.code } : {}),
      ...(n.expiresAt !== undefined ? { expiresAt: n.expiresAt } : {}),
      ...(n.cancelOnExpiry ? { cancelOnExpiry: true } : {}),
      ...(n.onTimeout ? { onTimeout: n.onTimeout } : {}),
      ...(n.priority ? { priority: n.priority } : {}),
      ...(n.idempotencyKey ? { idempotencyKey: n.idempotencyKey } : {}),
      status: "pending",
      createdAt: at,
      updatedAt: at,
    };
    const built = buildInboxCard(rec, this.register);
    const warnings = [...n.warnings];
    const refused = built.attached.map((ok, i) => (ok ? -1 : i)).filter((i) => i >= 0);
    // Never say why (missing vs. denied vs. wrong type): the answer would be a file-existence oracle.
    if (refused.length) warnings.push(`media ${refused.map((i) => `[${i}]`).join(", ")} not attached: not an allowed media file under the configured media roots`);
    this.asks.set(id, rec);
    this.cards.set(id, built);
    try {
      this.persist();
    } catch (e) {
      // Disk and memory never diverge: the ask, its card and the item number are taken back.
      this.asks.delete(id);
      this.cards.delete(id);
      this.nextItemNumber = prevItemNumber;
      throw e;
    }
    this.sweepFailureBackoffMs = 0;
    this.sweepBackoffUntil = 0;
    if (storedOnTimeout(rec) && !this.sweeping) this.armExpiryTimer();
    this.emit({ type: "ask_created", askId: id, cardId: `${CARD_PREFIX}${id}`, agent: rec.agent, itemNumber: rec.itemNumber, title: rec.title, ...(rec.priority ? { priority: rec.priority } : {}) });
    return { ask: this.view(rec), warnings, deduplicated: false };
  }

  /** Withdraws a pending ask (the card leaves the deck). Settled asks are returned unchanged. */
  /**
   * Withdraws a pending ask. `reason: "expired"` is the agent's own deadline for a card too short for a
   * server deadline (MCP `cancelOnTimeout` under 5 s): it is recorded like the server's "cancel" default.
   */
  cancel(id: string, opts: { reason?: "expired" } = {}): InboxAskView | null {
    const rec = ID_RE.test(id) ? this.asks.get(id) : undefined;
    if (!rec) return null;
    if (rec.actionPending) throw new DispatchError("already_sending", "the owner is answering this ask", 409);
    if (rec.status === "pending") {
      const now = this.now();
      this.settle(
        rec,
        opts.reason === "expired"
          ? { status: "cancelled", summary: "期限切れにより自動的に取り下げられました（オーナーは未回答）。", reason: "expired", appliedDefault: { action: "cancel", requested: "cancel" }, handling: "action_required", readBackAt: null, answeredAt: now }
          : { status: "cancelled", summary: "エージェントが問いを取り下げました（オーナーは未回答）。", readBackAt: null, answeredAt: now },
      );
    }
    return this.view(rec);
  }

  private settle(rec: StoredAsk, resolution: InboxResolution, snapshot?: HistoryCardSnapshot): void {
    this.assertWritable();
    const before = { status: rec.status, resolution: rec.resolution, snapshot: rec.snapshot, updatedAt: rec.updatedAt };
    const built = this.cards.get(rec.id);
    rec.status = resolution.status;
    rec.resolution = resolution;
    const cleanSnap = sanitizeSnapshot(snapshot);
    if (cleanSnap) rec.snapshot = cleanSnap;
    rec.updatedAt = resolution.answeredAt;
    this.cards.delete(rec.id);
    try {
      this.persist();
    } catch (e) {
      // Still pending in memory and on disk; nobody is woken and no event is sent.
      rec.status = before.status;
      if (before.resolution === undefined) delete rec.resolution;
      else rec.resolution = before.resolution;
      if (before.snapshot === undefined) delete rec.snapshot;
      else rec.snapshot = before.snapshot;
      rec.updatedAt = before.updatedAt;
      if (built) this.cards.set(rec.id, built);
      throw e;
    }
    if (storedOnTimeout(rec) && !this.sweeping) this.armExpiryTimer();
    this.emit({ type: "ask_resolved", askId: rec.id, cardId: `${CARD_PREFIX}${rec.id}`, agent: rec.agent, itemNumber: rec.itemNumber, title: rec.title, status: resolution.status, ...(resolution.reason ? { reason: resolution.reason } : {}), ...(resolution.handling && resolution.handling !== "action_required" ? { handling: resolution.handling } : {}), ...(resolution.actionOutcome ? { actionOutcome: resolution.actionOutcome } : {}) });
    const ws = this.waiters.get(rec.id);
    if (ws) {
      this.waiters.delete(rec.id);
      // The resolution is already committed: a throwing waiter must never be reported as a store write
      // failure (which would trigger sweep backoff or roll-back logic) nor stop the remaining waiters.
      for (const w of ws) {
        try {
          w();
        } catch (e) {
          this.log(`[inbox] waiter callback failed for #${rec.itemNumber}: ${(e as Error)?.message?.slice(0, 120) ?? String(e)}`);
        }
      }
    }
  }

  // ---- owner actions (from /api/decide, /api/clarify, /api/comment) ---------

  /** The pending card a payload points at; botName and itemNumber must match it (same rule as Orca). */
  private pendingFor(p: { cardId: unknown; botName: unknown; itemNumber: unknown }): { rec: StoredAsk; card: Card } {
    this.sweepExpired();
    const id = typeof p.cardId === "string" ? p.cardId.slice(CARD_PREFIX.length) : "";
    const rec = ID_RE.test(id) ? this.asks.get(id) : undefined;
    if (!rec) throw new DispatchError("unknown_card", "card is not in the current queue; refresh first", 409);
    if (rec.status !== "pending") throw expiredRejection(rec) ?? new DispatchError("already_resolved", "this ask was already answered or withdrawn; refresh first", 409);
    if (rec.actionPending) throw new DispatchError("already_sending", "the owner is answering this ask", 409);
    if (p.botName !== rec.agent || p.itemNumber !== rec.itemNumber) throw new DispatchError("unknown_card", "card does not match the agent / item number; refresh first", 409);
    let built = this.cards.get(rec.id);
    if (!built) {
      built = buildInboxCard(rec, this.register);
      this.cards.set(rec.id, built);
    }
    return { rec, card: built.card };
  }

  private static confirmLive(p: { mode?: unknown; confirmLive?: unknown }): void {
    if (p.mode !== "live" || p.confirmLive !== true) throw new DispatchError("confirm_live", "LIVE dispatch needs mode: \"live\" and confirmLive: true");
  }

  decide(p: DecisionPayload, attachments: readonly ResolvedChatAttachment[] = []): DispatchResult | Promise<DispatchResult> {
    const note = checkDecisionShape(p);
    GenericInbox.confirmLive(p);
    const { rec, card } = this.pendingFor(p);
    const attById = new Map(attachments.map((a) => [a.id, a]));
    const browserAttachments = attachments.length
      ? attachments.map((a) => attachmentView(a, "/api/comment/attachment"))
      : undefined;
    // Same rules as Orca: walls, sequences answered in one go, irreversible choices need the hold.
    const built = buildDecisionMessage(card, p, note, {
      audience: "agent",
      attachments,
      attachmentBaseUrl: "/api/inbox/attachments",
    });
    const snapshot = buildDecisionSnapshot(card, p, browserAttachments);
    // Safety guard: any note, per-question comment, or attachment forces action_required even if option has wake: "none".
    const { handling, onSelectDone } = resolveDecisionHandling(built.answers, note);
    const { plan } = built;
    const resolution: InboxResolution = {
      status: "answered",
      summary: built.body.trim(),
      answers: built.answers.map(({ q, choice, comment, attachmentIds, multi, multiBy }): InboxAnswer => {
        const prompt = card.questions[q]?.prompt || card.question || card.title;
        // A per-question free comment: the owner's own words (and/or attachments) instead of one of the agent's options.
        if (comment !== undefined) {
          const stepAtts = (attachmentIds ?? [])
            .map((id) => attById.get(id))
            .filter((x): x is ResolvedChatAttachment => !!x)
            .map((a) => attachmentView(a, "/api/inbox/attachments"));
          return {
            q,
            prompt,
            option: null,
            label: comment || choice.label,
            kind: "comment",
            via: "comment",
            comment,
            ...(stepAtts.length ? { attachments: stepAtts } : {}),
          };
        }
        // Several options at once: `label` is Orca's own "A, B" wording; the arrays are authoritative.
        if (multi) {
          return { q, prompt, option: null, label: choice.label, kind: "reply", multi: true, options: multi.map((c) => c.replyIndex!), labels: multi.map((c) => c.label), ...(multiBy ? { multiBy } : {}) };
        }
        const original = choice.replyIndex==null ? undefined : rec.erabo?.options[choice.replyIndex];
        return { q, prompt, option: choice.replyIndex, label: choice.label, kind: choice.kind,
          ...(original && rec.erabo ? {erabo:{questionId:rec.erabo.questionId,optionId:original.id}} : {}) };
      }),
      note: note || null,
      held: built.held,
      via: built.via,
      handling: plan ? "action_required" : handling,
      ...(!plan && onSelectDone ? { onSelect: "done" as const } : {}),
      readBackAt: null,
      answeredAt: this.now(),
    };
    if (plan) {
      const commit = (result: PlannedResult): DispatchResult => {
        this.settle(rec, { ...resolution, ...result, answeredAt: this.now() }, snapshot);
        return { ok: true, sent: true, sandbox: false, message: "Answer saved", ...result };
      };
      if ("wakeTriggered" in plan) return commit(plan);
      this.assertWritable();
      // Claim synchronously before any await. Expiry, cancellation and double taps respect this marker.
      rec.actionPending = { ...resolution, wakeTriggered: true, actionOutcome: {
        actionId: plan.id, status: "fallback_error", reasonCode: "action_unconfirmed", fallbackWake: true, durationMs: 0,
      } };
      try { this.persist(); } catch (e) { delete rec.actionPending; throw e; }
      return executeAction(plan, this.actionRunners, { held: built.held }).then(result => {
        const reservation = rec.actionPending;
        delete rec.actionPending;
        try { return commit(result); }
        catch (e) { rec.actionPending = reservation; throw e; }
      });
    }
    this.settle(rec, resolution, snapshot);
    if (handling === "record_only") {
      return {
        ok: true,
        sent: true,
        sandbox: false,
        handling: "record_only",
        ...(onSelectDone ? { onSelect: "done" as const } : {}),
        message: onSelectDone
          ? `${rec.agent} #${rec.itemNumber} 完了として記録`
          : `${rec.agent} #${rec.itemNumber} 記録のみ`,
      };
    }
    return { ok: true, sent: true, sandbox: false, handling: "action_required", message: `${rec.agent} #${rec.itemNumber} へ回答を返しました` };
  }

  clarify(p: ClarifyPayload, attachments: readonly ResolvedChatAttachment[] = []): { result: DispatchResult; request: ClarifyRequest; card: Card } {
    const request = checkClarify(p);
    GenericInbox.confirmLive(p);
    const { rec, card } = this.pendingFor(p);
    const attachmentBaseUrl = "/api/inbox/attachments";
    const msg = formatClarifyMessage(card, request, { audience: "agent", attachments, attachmentBaseUrl });
    const snapshot = buildClarifySnapshot(card, p, request, attachments.map((a) => attachmentView(a, "/api/comment/attachment")));
    const { reason, reasons, visualStyle, lang, unknownTerms } = request;
    const action = escalate(card, "escalated_clarify");
    this.settle(rec, {
      status: "clarify",
      summary: msg.body.trim(),
      clarify: {
        reason, reasons, ...(visualStyle ? { visualStyle } : {}), lang, reasonText: reasonTitles(request),
        request: clarifyRequestText(request),
        unknownTerms, note: request.note || null,
        ...(attachments.length ? { attachments: attachments.map((a) => attachmentView(a, attachmentBaseUrl)) } : {}),
      },
      note: request.note || null,
      handling: "action_required",
      ...action,
      readBackAt: null,
      answeredAt: this.now(),
    }, snapshot);
    return { result: { ok: true, sent: true, sandbox: false, handling: "action_required", ...action, message: `${rec.agent} #${rec.itemNumber} へ言い直しを頼みました` }, request, card };
  }

  comment(p: CommentPayload, attachments: readonly ResolvedChatAttachment[] = []): DispatchResult {
    const { text, chips, questionContext: shape } = checkComment(p, { attachmentCount: attachments.length });
    GenericInbox.confirmLive(p);
    const { rec, card } = this.pendingFor(p);
    const questionContext = resolveQuestionContext(card, shape);
    const agentAttachments = attachments.length ? attachments.map((a) => attachmentView(a, "/api/inbox/attachments")) : undefined;
    const browserAttachments = attachments.length ? attachments.map((a) => attachmentView(a, "/api/comment/attachment")) : undefined;
    const msg = formatCommentMessage(card, text, chips, {
      audience: "agent",
      questionContext,
      attachments,
      attachmentBaseUrl: "/api/inbox/attachments",
    });
    const snapshot = buildCommentSnapshot(card, p, browserAttachments);
    const action = planComment(card, p, attachments.length > 0);
    this.settle(rec, {
      status: "comment",
      summary: msg.body.trim(),
      comment: {
        text: text.trim(),
        chips,
        ...(questionContext ? { questionContext } : {}),
        ...(agentAttachments ? { attachments: agentAttachments } : {}),
      },
      note: text.trim() || null,
      handling: "action_required",
      ...action,
      readBackAt: null,
      answeredAt: this.now(),
    }, snapshot);
    return { ok: true, sent: true, sandbox: false, handling: "action_required", ...action, message: `${rec.agent} #${rec.itemNumber} へコメントを返しました` };
  }

  // ---- long-poll -----------------------------------------------------------

  /**
   * Resolves as soon as the ask is settled (answered / clarify / comment / cancelled), immediately
   * when it already is, or with status "pending" after `timeoutMs` or when `signal` aborts.
   * Every path removes its timer, waiter and abort listener. null = unknown id.
   */
  waitForResolution(id: string, timeoutMs: number, signal?: AbortSignal): Promise<InboxWaitResult | null> {
    this.sweepExpired();
    const rec = ID_RE.test(id) ? this.asks.get(id) : undefined;
    if (!rec) return Promise.resolve(null);
    const snapshot = (): InboxWaitResult => {
      const cur = this.asks.get(id) ?? rec;
      return { ok: true, status: cur.status, ask: this.view(cur) };
    };
    if (rec.status !== "pending" || signal?.aborted || timeoutMs <= 0) return Promise.resolve(snapshot());
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        const set = this.waiters.get(id);
        if (set) {
          set.delete(finish);
          if (set.size === 0) this.waiters.delete(id);
        }
        resolve(snapshot());
      };
      const timer = setTimeout(finish, timeoutMs);
      signal?.addEventListener("abort", finish, { once: true });
      let set = this.waiters.get(id);
      if (!set) {
        set = new Set();
        this.waiters.set(id, set);
      }
      set.add(finish);
    });
  }

  /** Open long-poll waiters (tests use it to prove nothing leaks). */
  get waiterCount(): number {
    let n = 0;
    for (const s of this.waiters.values()) n += s.size;
    return n;
  }
}

/** Clamp `?timeoutMs=`: default INBOX_WAIT_DEFAULT_MS, never above INBOX_WAIT_MAX_MS, never negative. */
export function parseWaitTimeout(raw: string | null): number {
  if (raw === null || raw.trim() === "") return INBOX_WAIT_DEFAULT_MS;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new DispatchError("bad_timeout", "timeoutMs must be a number of milliseconds", 400);
  return Math.min(Math.max(0, Math.floor(n)), INBOX_WAIT_MAX_MS);
}

/** Parse `?limit=` on GET /api/inbox/asks: undefined when omitted, else integer clamped to 1..100. */
export function parseInboxListLimit(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === "") return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new DispatchError("bad_limit", `limit must be an integer (1..${INBOX_LIST_LIMIT_MAX})`, 400);
  return Math.min(Math.max(1, n), INBOX_LIST_LIMIT_MAX);
}

/** Merges Orca bots and inbox agents by name (counts and worker summaries combine), keeping Orca order first. */
export function mergeBots(orca: BotStatus[], inbox: BotStatus[]): BotStatus[] {
  const out = orca.map((b) => ({
    ...b,
    ...(b.workers ? { workers: b.workers.map((w) => ({ ...w })) } : {}),
  }));
  for (const ib of inbox) {
    const same = out.find((b) => b.name === ib.name);
    if (same) {
      same.needsYou += ib.needsYou;
      same.inProgress = Math.max(same.inProgress, ib.inProgress);
      if (ib.selfWorking === true) same.selfWorking = true;
      else if (same.selfWorking === undefined && typeof ib.selfWorking === "boolean") same.selfWorking = ib.selfWorking;
      const mergedWorkers = mergeBotWorkers(same.workers, ib.workers);
      const count = Math.max(same.workerCount ?? 0, ib.workerCount ?? 0, mergedWorkers.length);
      if (same.workerCount !== undefined || ib.workerCount !== undefined || mergedWorkers.length > 0) {
        same.workerCount = count;
        same.workers = mergedWorkers;
      }
      if (typeof ib.lastActiveAt === "number" && Number.isFinite(ib.lastActiveAt) && ib.lastActiveAt > 0) {
        same.lastActiveAt =
          typeof same.lastActiveAt === "number" && Number.isFinite(same.lastActiveAt)
            ? Math.max(same.lastActiveAt, ib.lastActiveAt)
            : ib.lastActiveAt;
      }
      if (ib.liveness === "active") same.liveness = "active";
      else if (same.liveness === undefined && ib.liveness !== undefined) same.liveness = ib.liveness;
      if (same.needsYou > 0) same.led = "needs-you";
      else if (!same.paused && (same.inProgress > 0 || same.selfWorking === true || (same.workerCount ?? 0) > 0)) same.led = "in-progress";
    } else {
      out.push({
        ...ib,
        ...(ib.workers ? { workers: ib.workers.map((w) => ({ ...w })) } : {}),
      });
    }
  }
  return out;
}
