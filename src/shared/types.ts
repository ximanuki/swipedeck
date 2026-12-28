// Shared types between the Bun server and the browser client.
// Keep this file free of runtime imports so both sides can use it.

import type { ChatAttachment } from "./agent-chat";
import type { AgentLiveness } from "./agent-liveness";
import type { ClarifyReasonId } from "./clarify-reasons";
import type { RailPrefs } from "./rail-prefs";

/** How a card's 4 edges are assigned. */
export type Mode = "fixed" | "dynamic";

/** Swipe direction (screen space). */
export type Direction = "right" | "left" | "up" | "down";

/** Whether decisions are simulated (sandbox) or delivered to real Orca bots (live). */
export type RunMode = "sandbox" | "live";

export const DIRECTIONS: readonly Direction[] = ["right", "left", "up", "down"] as const;

/**
 * Every option a question shows, in reading order: the 4 swipe edges (right, left, up, down) then
 * the 5th+ tap rows. Scanners (glossary, clarify chips, URL pills) use this so no edge is skipped.
 */
export function allChoices(choices: Partial<ChoiceMap> | null | undefined, more: readonly ChoiceOption[] = []): ChoiceOption[] {
  const out: ChoiceOption[] = [];
  for (const d of DIRECTIONS) {
    const c = choices?.[d];
    if (c) out.push(c);
  }
  return [...out, ...more];
}

/** Meaning of a choice. Fixed cards use go/reject/god, dynamic cards use reply. */
export type ChoiceKind = "go" | "reject" | "god" | "reply";

/** Optional per-option wake behavior when selected without note/comment/clarify. */
export type OptionWake = "default" | "immediate" | "none";
export const OPTION_WAKE_VALUES: readonly OptionWake[] = ["default", "immediate", "none"];

/** Optional per-option completion intent when selected without note/comment/clarify. */
export type OptionOnSelect = "none" | "done";
export const OPTION_ON_SELECT_VALUES: readonly OptionOnSelect[] = ["none", "done"];

export const ACTION_IDS = ["record_only", "item_done", "item_cancel", "item_wait", "gh_pr_merge", "preset_runbook"] as const;
export type WhitelistedActionId = typeof ACTION_IDS[number];
type ItemTarget = { itemId?: number; expectedVersion?: number };
export type WhitelistedAction =
  | { id: "record_only"; onSelect?: OptionOnSelect }
  | (ItemTarget & { id: "item_done"; note?: string })
  | (ItemTarget & { id: "item_cancel"; reason: string })
  | (ItemTarget & { id: "item_wait"; note: string })
  | { id: "gh_pr_merge"; repo: string; prNumber: number; expectedHeadSha: string; method?: "squash" | "merge" | "rebase"; deleteBranch?: boolean }
  | { id: "preset_runbook"; presetId: string; params?: Record<string, string>; expectedVersion?: number; expectedHeadSha?: string };

export const ACTION_REASONS = [
  "escalated_note", "escalated_comment", "escalated_clarify", "escalated_attachment", "escalated_multi",
  "invalid_target", "version_mismatch", "item_not_pending", "open_pr", "live_worker", "active_wait",
  "repo_not_allowed", "pr_not_open", "pr_draft", "head_mismatch", "not_mergeable", "merge_not_clean",
  "changes_requested", "checks_not_green", "preset_invalid", "params_invalid", "hold_required",
  "preflight_failed", "execution_failed", "timeout", "action_unconfirmed",
] as const;
export type ActionReasonCode = typeof ACTION_REASONS[number];
export const ACTION_STATUSES = ["executed", "escalated", "fallback_preflight", "fallback_error"] as const;
export interface ActionOutcome {
  actionId: WhitelistedActionId;
  status: typeof ACTION_STATUSES[number];
  reasonCode?: ActionReasonCode;
  durationMs: number;
  fallbackWake?: true;
}

export const RESOLUTION_HANDLINGS = ["action_required", "record_only", "action_executed"] as const;
export type ResolutionHandling = typeof RESOLUTION_HANDLINGS[number];

export interface ChoiceOption {
  /** Only presentation metadata travels to the browser. */
  action?: { id: WhitelistedActionId };
  irreversible?: true;
  kind: ChoiceKind;
  /** Short label shown on the pill and stamp (e.g. "承認 GO", or the bot's reply label). */
  label: string;
  /** Longer explanation shown on the pull-spotlight preview. */
  detail?: string;
  /** True for the bot's recommended reply. */
  recommended?: boolean;
  /** Index into the question's options for reply cards; null for fixed choices. */
  replyIndex: number | null;
  /** Layer 2: what choosing this means, split out of the bot's option detail. */
  plain?: PlainOption;
  /** Optional wake policy when this option is chosen without note/comment/clarify. */
  wake?: OptionWake;
  /** Optional completion action when this option is chosen without note/comment/clarify. */
  onSelect?: OptionOnSelect;
}

/** Whether a choice can be undone after the bot acts on it. */
export type Reversible = "yes" | "no" | "unknown";

/**
 * Comparison fields of a choice, all optional. The card lines them up as a small table, one column
 * per option, so the owner can see how the options differ without reading paragraphs.
 */
export interface CompareFields {
  /** What changes if this is chosen, written with its subject: whose what becomes what. */
  change?: string;
  pros?: string;
  cons?: string;
  /** Time or work it takes. */
  effort?: string;
}

export const COMPARE_KEYS = ["change", "pros", "cons", "effort"] as const;

/**
 * Layer 2 of a choice. Bots write it in the option `detail` as segments separated by
 * "／" or newlines: `起きること: … ／ Bot: … ／ あなた: … ／ 戻せる` or `戻せない（理由）`.
 * The comparison fields use the same grammar: `変わること: … ／ よい点: … ／ 悪い点: … ／ 手間: …`.
 */
export interface PlainOption extends CompareFields {
  /** What happens if this is chosen. */
  effect?: string;
  /** What the bot will do. */
  botDoes?: string;
  /** What the owner has to do by hand (e.g. "Mac で npm login"). Empty = nothing. */
  youDo?: string;
  reversible: Reversible;
  /** Why it cannot be undone (required for a red, irreversible card). */
  why?: string;
  /** Optional wake policy parsed from detail or structured option field. */
  wake?: OptionWake;
  /** Optional completion action parsed from detail or structured option field. */
  onSelect?: OptionOnSelect;
}

/** A term the bot glossed for the owner (`用語:` line in the ask context). */
export interface Term {
  word: string;
  note: string;
  /** "lexicon": added from the owner's LEXICON.md (知らない言葉), not written by the bot. */
  source?: "bot" | "lexicon";
}

/**
 * How the card is laid out. Decided from the ask's shape, never by the bot:
 * sequence (2+ questions) > multi (3+ options) > ab-media (2 + media) > ab-text (2 long) >
 * confirm (2 short) > review (0 options + media) > open (0 options, no media).
 */
export type CardKind = "sequence" | "multi" | "ab-media" | "ab-text" | "confirm" | "review" | "open";
// Naming note: CardKind "multi" is a LAYOUT (3+ options stacked, or a multi-select question); whether a
// question accepts several picks is `AskQuestionCard.multi` (MultiSource), never the card kind.

/**
 * Why a question accepts several options in one reply: "ask" = the asker said so (`multi: true`),
 * "hint" = the prompt says so in words (shared/multi-hint.ts).
 */
export type MultiSource = "ask" | "hint";

/** Who made an answer multi-select: the asker, the prompt wording, or the owner's own toggle. */
export type MultiBy = MultiSource | "owner";

/** One question of an ask. A card with 2+ questions is a `sequence`. */
export interface AskQuestionCard {
  index: number;
  prompt: string;
  /** Right = recommended, then left, up, down (options 1..4). An empty edge is a wall. */
  choices: ChoiceMap;
  /** 5th option onwards: chosen by tapping the row, not by swiping. */
  more: ChoiceOption[];
  /**
   * Set when the question accepts several options (only with 2+ reply options; fixed go / reject /
   * god choices never become multi). Absent = single select.
   */
  multi?: MultiSource;
  /** The matched wording (multi === "hint" only). */
  multiHintPhrase?: string;
  /**
   * Wording-hint questions only: the 推奨 mark comes from the single-select default (the first option),
   * not from the asker. Multi rows then show no 推奨 badge; single mode keeps it (same as before).
   */
  implicitRecommended?: true;
}

/** Layer 1: the part of the card that must be readable without opening anything. */
export interface CardLayers {
  /** True when the bot wrote the plain layers itself (`決めること:` in the context). */
  plain: boolean;
  /** One sentence: what is being decided. Falls back to the first question's prompt. */
  decide: string;
  /** What is blocked until this is decided. */
  stopped?: string;
  /** Reassurance, e.g. "the failure was not caused by the code". */
  reassurance?: string;
  /** How it is now / how it will be (`変更前:` and `変更後:` lines). Shown side by side when both are set. */
  before?: string;
  after?: string;
  terms: Term[];
  /** Layer 3: the bot's original text (context of the ask), shown on tap. */
  original: string;
  /**
   * Code / diff blocks: fenced blocks (```lang … ```) found in the context plus the inbox `code` field.
   * Plain strings, rendered as text (never innerHTML). Absent when there are none.
   */
  codeBlocks?: CodeBlock[];
}

/** One code or diff block shown on a card (plain text; the client never parses it as HTML). */
export interface CodeBlock {
  /** Short caption, e.g. a file name. */
  label?: string;
  /** Language hint, e.g. "diff", "ts" (letters, digits, + # . _ -). */
  lang?: string;
  content: string;
}

export interface CardRisk {
  /** At least one choice says 戻せない with a reason: red card, hold-to-confirm. */
  irreversible: boolean;
  why?: string;
  /** Words like 公開・本番・削除 appear but the bot gave no reason: flagged, not red. */
  suspected: boolean;
}

/** 4-edge choice map. `null` means the edge is a physical wall (no choice). */
export type ChoiceMap = Record<Direction, ChoiceOption | null>;

export type MediaKind = "image" | "video" | "svg" | "animated-svg" | "audio" | "pdf" | "file";

export interface MediaAsset {
  /** Opaque server-minted id (live) or a static sandbox id. Never a filesystem path. */
  id: string;
  kind: MediaKind;
  name: string;
  /** width / height. Used to decide 90° rotation in fullscreen. */
  aspect: number;
  mime?: string;
  /** Same-origin URL (`/api/media/<id>`) for live media. */
  url?: string;
  bytes?: number;
}

export interface CardLink {
  kind: string;
  title: string;
  url?: string;
}

export interface EraboBrief {
  questionId: string;
  requireExplicit: boolean;
  showFull: boolean;
  options: {id: string; summary: string; source: string}[];
}

/** Optional notification urgency on a card (Q8: omitted = "normal"). */
export type CardPriority = "high" | "normal" | "low";
export const CARD_PRIORITIES: readonly CardPriority[] = ["high", "normal", "low"];

/** What an inbox ask does by itself once its deadline passes. */
export type TimeoutAction = "stop" | "recommended" | "renotify" | "cancel";

/** The card's "if there is no reply" line. */
export interface CardTimeout {
  action: TimeoutAction;
  /** "recommended": the label that will be chosen, one per question (agent order). */
  labels?: string[];
  /** Set when the agent asked for something else and the server runs `action` instead. */
  instead?: "renotify" | "irreversible";
}

export interface Card {
  /** Inert text only. Option IDs follow agent order, independent of swipe directions. */
  erabo?: EraboBrief;
  /** A local two-choice onboarding card generated by SwipeDeck. */
  practice?: true;
  /** Stable id: `sandbox:<n>` or `orca:<bot>:<number>`. */
  id: string;
  source: RunMode;
  botName: string;
  itemNumber: number;
  title: string;
  /** One-line gist of the question. */
  gist: string;
  /** The full question text (markdown-ish plain text). */
  body: string;
  doneMeans: string;
  mode: Mode;
  /** The decision question (decisions[0].question) or a fixed-mode prompt. */
  question: string;
  choices: ChoiceMap;
  media: MediaAsset[];
  links: CardLink[];
  /** Orca ask event id (the comment event that carries `ask`), if any. */
  eventId?: string;
  status: string;
  /** Layout kind. */
  kind: CardKind;
  /** Layers 1 and 3. */
  layers: CardLayers;
  /** Every question of the ask (1 for most cards). `choices` mirrors questions[0]. */
  questions: AskQuestionCard[];
  risk: CardRisk;
  /** Side-chat source (set only for non-"home" chats): the chat's title, shown as a pill on the card. */
  chatTitle?: string;
  /** Side-chat kind (never "home"). */
  chatKind?: string;
  /** Opaque reference for matching a card to the same live conversation, never an address. */
  chatRef?: string;
  /** Epoch ms after which the asking agent stops waiting (live countdown on the card). */
  expiresAt?: number;
  /** Optional epoch ms when this card was created (used for waiting-time display). */
  createdAt?: number;
  /** Optional notification priority ("high" = immediate, "normal" = default, "low" = silent). */
  priority?: CardPriority;
  /** What happens when `expiresAt` passes unanswered (inbox asks that set `onTimeout`; absent = the card keeps waiting). */
  onTimeout?: CardTimeout;
  /** Question-gate rules this question still trips: it is shown anyway, with a quiet notice. */
  gateNotice?: Array<"visual_without_media" | "options_without_outcomes" | "unreachable_url" | "markdown_attachment">;
}

/** How heavy the owner says an incident report is. Leaving it out is always allowed. */
export const INCIDENT_SEVERITIES = ["critical", "structural", "minor"] as const;
export type IncidentSeverity = (typeof INCIDENT_SEVERITIES)[number];

/** `POST /api/incidents`: one tap of Report incident. Who and what it is about is read from the server's own card. */
export interface IncidentPayload extends TargetExpectation {
  cardId: string;
  botName: string;
  itemNumber: number;
  mode?: RunMode;
  /** The owner's words exactly as typed. Absent or blank: recorded as null. */
  note?: string;
  /** Absent or null: recorded as null and unconfirmed. */
  severity?: IncidentSeverity | null;
}

/** `GET` / `PUT /api/question-gate`: the switch and how often it has acted. */
export interface QuestionGateResponse {
  ok: true;
  enabled: boolean;
  stats: {
    bounced: number;
    shownWithNotice: number;
    byRule: Record<"visual_without_media" | "options_without_outcomes" | "unreachable_url" | "markdown_attachment", number>;
  };
}

export type LedState = "needs-you" | "in-progress" | "idle" | "paused";

/** Short, path-free summary of one background worker spawned by a bot. */
export interface BotWorkerSummary {
  /** Short human-readable summary label (never a local path or secret). */
  label: string;
  itemNumber?: number;
  state?: string;
}

/** Where a bot's picture comes from: Orca's mascot art, an uploaded image, an emoji tile, a built-in AI agent icon or a generated initial tile. */
export type BotAvatarKind = "mascot" | "upload" | "emoji" | "agent" | "fallback";

/** Same-origin bot picture (`/api/bot-avatar/<name>?v=<hash>`); never a filesystem path. */
export interface BotAvatarInfo {
  avatarUrl: string;
  avatarColor: string;
  avatarKind: BotAvatarKind;
}

export interface BotStatus {
  id: string;
  name: string;
  paused: boolean;
  chats: number;
  needsYou: number;
  inProgress: number;
  led: LedState;
  /** Bot itself is actively executing a turn / thinking / replying. */
  selfWorking?: boolean;
  /** Number of active background workers spawned by this bot. */
  workerCount?: number;
  /** Redacted short summaries of active background workers. */
  workers?: BotWorkerSummary[];
  avatarUrl?: string;
  avatarColor?: string;
  avatarKind?: BotAvatarKind;
  /** Rail origin: Orca bot vs external MCP / HTTP inbox agent. */
  origin?: "orca" | "external";
  /** Earliest contact epoch ms for external agent first-come-first-served ordering. */
  firstSeenAt?: number;
  /** True when a known external agent is currently offline (read-only history view). */
  offline?: boolean;
  /** Latest observed Inbox or Orca chat activity, in epoch milliseconds. */
  lastActiveAt?: number;
  /** Active while working or within AGENT_ACTIVE_WINDOW_MS of the latest activity. */
  liveness?: AgentLiveness;
}

export interface QueueResponse {
  /** Only set by the isolated, synthetic demo provider. */
  demoMode?: boolean;
  mode: RunMode;
  cards: Card[];
  bots: BotStatus[];
  /** Pictures for every bot name on screen (bots + card owners), keyed by name. */
  botAvatars?: Record<string, BotAvatarInfo>;
  /** Server-persisted bot rail ordering & visibility preferences. */
  railPrefs?: RailPrefs;
  fetchedAt: number;
  errors: string[];
  /** LIVE: answered asks hidden until their bot moves them on (二重表示ガード). */
  awaitingBot?: number;
}

/**
 * One answer inside a decision: question `q` answered by a swipe edge (`dir`), by a tap row
 * (`more`, index into that question's `more`) or, on multi-question cards only, by the owner's own
 * words (`comment`, 「コメントで答える」) or, on a multi-select question, by several options at once
 * (`options`). Exactly one of `dir` / `more` / `comment` / `options` is set.
 */
export interface AnswerPick {
  q: number;
  dir?: Direction;
  more?: number;
  /** Free-text answer for question `q` (multi-question cards; 1..ANSWER_COMMENT_MAX chars after trim, or empty when attachmentIds is non-empty). */
  comment?: string;
  /** Uploaded attachment IDs for a per-question comment answer (`comment !== undefined`, max 6, 32-hex each). */
  attachmentIds?: string[];
  /**
   * Several options of question `q` in one answer: indices into the question's ORIGINAL options
   * (ChoiceOption.replyIndex), 1..MULTI_PICK_MAX, unique. Exactly one of dir / more / comment / options.
   */
  options?: number[];
}

/**
 * Shape-only sanity cap on `AnswerPick.options` (Orca allows 8 options; the inbox has no option-count
 * cap). The real bound is the question's own reply options, checked in resolvePicks.
 */
export const MULTI_PICK_MAX = 64;

/** Max length of one per-question free-comment answer (same budget as a comment). */
export const ANSWER_COMMENT_MAX = 4000;

/**
 * Which question of a multi-question card an immediate comment is about (0-based `index` of `total`).
 * The server re-reads `prompt` and `total` from the card, so a client cannot forge another question's text.
 */
export interface QuestionContext {
  index: number;
  total: number;
  prompt?: string;
}

/**
 * Optional target integrity fields (captured when the owner opened the sheet / started the gesture).
 * The server refuses the answer with 409 `target_mismatch` / `stale_target` when they disagree with
 * the payload or the card it resolves. Older clients and CLI callers may omit them.
 */
export interface TargetExpectation {
  expectedCardId?: string;
  expectedBot?: string;
  expectedItemNumber?: number;
  /** Inbox ask id (`inbox:<id>` suffix) or Orca ask event id. */
  expectedAskId?: string;
  expectedAskEventId?: string;
}

export interface DecisionPayload extends TargetExpectation {
  cardId: string;
  botName: string;
  itemNumber: number;
  /** Single swipe on question 0 (down = the 4th option when present). Ignored when `answers` is given. */
  direction?: Direction;
  /** Tap rows and sequences: every answer of the card, sent as one message. */
  answers?: AnswerPick[];
  mode: RunMode;
  confirmLive?: boolean;
  /** Set only after the owner held the 押さえて確定 button for an irreversible choice. */
  confirmIrreversible?: boolean;
  /** "ひとこと足す": a short note sent together with the choice (max NOTE_MAX chars). */
  note?: string;
  /** Idempotency key (REQUEST_ID_RE): a retry with the same key never sends twice. */
  requestId?: string;
}

/** Max length of the "ひとこと" note sent with a decision. */
export const NOTE_MAX = 1000;

export interface CommentPayload extends TargetExpectation {
  cardId: string;
  botName: string;
  itemNumber: number;
  text: string;
  chips: string[];
  mode: RunMode;
  confirmLive?: boolean;
  /** Multi-question cards: the question on screen when the comment drawer opened (omitted otherwise). */
  questionContext?: QuestionContext;
  /** Uploaded attachment IDs (max 6, 32-hex each) validated server-side. */
  attachmentIds?: string[];
  /** Idempotency key (REQUEST_ID_RE): a retry with the same key never sends twice. */
  requestId?: string;
}

export interface DispatchResult {
  /** Local commit only. Codex delivery has its own subsequent receipt. */
  awaitingReceipt?: true;
  ok: boolean;
  /** true only when `orca orchestration send` actually ran. */
  sent: boolean;
  sandbox: boolean;
  message: string;
  /** true when this is the saved result of an earlier request with the same `requestId` (nothing re-sent). */
  replayed?: boolean;
  /** "record_only" when settled without waking the agent (wake: "none" and no note/comment/clarify). */
  handling?: ResolutionHandling;
  actionOutcome?: ActionOutcome;
  wakeTriggered?: boolean;
  /** "done" when settled as record_only via options carrying onSelect: "done". */
  onSelect?: OptionOnSelect;
}

/**
 * Idempotency key of one owner action (decide / clarify / comment). Generated once by the client per
 * action and reused on every retry of that action.
 */
export const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** Which answer endpoint a `requestId` belongs to. */
export type ActionKind = "decide" | "clarify" | "comment";

/**
 * Server-side outcome of a `requestId`:
 * - inflight: being handled right now.
 * - sent: delivered (or settled, for the inbox); `result` is what the POST returned.
 * - rejected: refused with a 409 target rejection (nothing was sent).
 * - failed: a definitive failure before anything was sent; a retry with the same key runs again.
 * - unknown_after_send: the send command timed out after it may have been accepted (never re-sent).
 * - unknown: this server has never seen the key (safe to send again with the same key).
 */
export type OutcomeState = "inflight" | "sent" | "rejected" | "failed" | "unknown_after_send" | "unknown";

export interface OutcomeResponse {
  ok: true;
  state: OutcomeState;
  result?: DispatchResult;
  status?: number;
  code?: string;
  message?: string;
}

/** Outcome of a `requestId` that is not (or not only) a history row: inbox answers, unknown sends. */
export interface RequestReceipt {
  requestId: string;
  cardId: string;
  action: ActionKind;
  state: "sent" | "unknown_after_send";
  at: number;
  result?: DispatchResult;
  /** The Orca ask event id for an unconfirmed send, for restart-safe SENT_TTL_MS suppression. */
  sentEventId?: string;
}

export interface ApiError {
  ok: false;
  error: string;
  code: string;
}

/** Why the owner did not understand an ask ("分からん"). */
export type ClarifyReason = "term" | "consequence" | "context" | "visual";
export const CLARIFY_REASONS: readonly ClarifyReason[] = ["term", "consequence", "context", "visual"] as const;

/** Every reason the owner can pick (src/shared/clarify-reasons.ts). `ClarifyReason` stays as the one-value summary older readers use. */
export type { ClarifyReasonId };

/** How the owner wants to be shown it (reason "visual" only). */
export type ClarifyVisualStyle = "auto" | "compare" | "illustration" | "video" | "prototype";
export const CLARIFY_VISUAL_STYLES: readonly ClarifyVisualStyle[] = ["auto", "compare", "illustration", "video", "prototype"] as const;

/** Language of the message the agent receives. */
export type ClarifyLang = "ja" | "en";

/** Max words per "分からん" request. */
export const UNKNOWN_TERMS_MAX = 20;

export interface ClarifyPayload extends TargetExpectation {
  cardId: string;
  botName: string;
  itemNumber: number;
  mode: RunMode;
  confirmLive?: boolean;
  /** One-value summary for servers and agents that do not know `reasons` (see `legacyReason`). */
  reason: ClarifyReason;
  /** Every picked reason (at least one). Without it, `[reason]`. The server recomputes `reason` from it. */
  reasons?: ClarifyReasonId[];
  /** Only used with reason "visual"; default "auto". */
  visualStyle?: ClarifyVisualStyle;
  /** Default "ja". */
  lang?: ClarifyLang;
  /** Words the owner did not know (reason "term"; allowed with other reasons too). */
  unknownTerms?: string[];
  note?: string;
  /** Idempotency key (REQUEST_ID_RE): a retry with the same key never sends twice. */
  requestId?: string;
}

/** One word of the owner's lexicon (~/.swipedeck/lexicon.md, or a legacy LEXICON.md). */
export interface LexiconEntry {
  word: string;
  /** Plain explanation; "" while waiting for a bot to rephrase it. */
  note: string;
  /** YYYY-MM-DD of the first registration. */
  added: string;
  /** How many times the owner marked it as unknown. */
  count: number;
  /** Where it came from, e.g. "ReleaseBot#93" or "手動". */
  source: string;
  /** false: 知らない言葉 (bots must gloss it). true: もう知っている言葉. */
  known: boolean;
}

export interface LexiconResponse {
  ok: true;
  mode: RunMode;
  /** true when backed by the LEXICON.md file (LIVE); false for the in-memory SANDBOX lexicon. */
  persistent: boolean;
  /** Resolved lexicon file for display (`~/…` under the home directory); null for the memory lexicon. */
  path?: string | null;
  entries: LexiconEntry[];
}

/** Where an answered card came from. */
export type HistorySource = "orca" | "inbox" | "sandbox";
export type HistoryKind = "decide" | "clarify" | "comment" | "cancelled";

/**
 * Confirmation from the dedicated local Codex runner, never a field of an
 * incoming ask. Received = picked up by the connector. Resumed = a new turn
 * actually started in the original thread. No thread identifiers go to the UI.
 */
export interface CodexReceipt {
  savedAt: number;
  receivedAt?: number;
  resumedAt?: number;
  completedAt?: number;
  issue?: "unavailable" | "changed" | "uncertain" | "interrupted" | "storage";
  response?: string;
  preview?: true;
}

/** One option captured in a history card snapshot. */
export interface HistorySnapshotOption {
  label: string;
  description?: string;
  recommended?: boolean;
  selected?: boolean;
}

/** One question captured in a history card snapshot (for multi-question cards). */
export interface HistorySnapshotQuestion {
  ask: string;
  options?: HistorySnapshotOption[];
  answer?: string;
  /** Path-free attachment metadata attached to this question's comment answer. */
  attachments?: ChatAttachment[];
}

/** Safe http(s) link captured in a history card snapshot. */
export interface HistorySnapshotLink {
  label: string;
  url: string;
}

/** Bounded snapshot of the original card at the time the owner answered it. */
export interface HistoryCardSnapshot {
  question?: string;
  original?: string;
  doneMeans?: string;
  options?: HistorySnapshotOption[];
  questions?: HistorySnapshotQuestion[];
  links?: HistorySnapshotLink[];
  note?: string;
  /** Path-free attachment metadata attached to an owner comment. */
  attachments?: ChatAttachment[];
}

/** Where a history detail payload came from (`GET /api/history/:id`). */
export type HistoryDetailSource = "snapshot" | "orca-live" | "summary-only";

/** One settled card in the answer history (`GET /api/history`). */
export interface HistoryRecord {
  /** The Orca question settled locally, for restart-safe suppression. */
  actionEventId?: string;
  /** The Orca ask event id answered via handoff, for restart-safe SENT_TTL_MS suppression. */
  sentEventId?: string;
  codexReceipt?: CodexReceipt;
  id: string;
  cardId: string;
  source: HistorySource;
  agent: string;
  itemNumber: number;
  title: string;
  kind: HistoryKind;
  /** One line: the chosen labels, the clarify reason or the comment (max 200 chars). */
  summary: string;
  answeredAt: number;
  /** Idempotency key of the action that produced this record (lets a retry be confirmed after a restart). */
  requestId?: string;
  /** Persisted original card snapshot (stripped from `GET /api/history` list responses). */
  snapshot?: HistoryCardSnapshot;
  /** Path-free attachment metadata for comment entries (never contains filesystem paths). */
  attachments?: ChatAttachment[];
  /** Lightweight hint on `GET /api/history` rows indicating detail/original lookup availability. */
  hasDetail?: boolean;
  /**
   * Media of the answered question, kept for the newest answers of each bot (Item #445). Same-origin
   * `/api/history-media/<id>` urls (or the demo deck's static sample urls). Never a filesystem path.
   */
  media?: MediaAsset[];
  /** How many media items the question had before retention removed them (shown as "expired"). */
  mediaExpired?: number;
  /** Whether the settled answer requires agent action or was recorded without waking the agent. */
  handling?: ResolutionHandling;
  actionOutcome?: ActionOutcome;
  wakeTriggered?: boolean;
  /** "done" when settled as record_only via options carrying onSelect: "done". */
  onSelect?: OptionOnSelect;
  /** Epoch ms when the agent read back a settled inbox ask (null while unread). */
  readBackAt?: number | null;
}

export interface HistoryResponse {
  ok: true;
  items: HistoryRecord[];
}

export interface HistoryDetailResponse {
  ok: true;
  item: HistoryRecord;
  detailSource: HistoryDetailSource;
  snapshot: HistoryCardSnapshot | null;
}

/** Server-Sent Event names on `GET /api/events`. */
export type LiveEventType = "connected" | "queue_changed" | "ask_created" | "ask_resolved" | "ask_renotify" | "chat_unread_changed" | "ping";

export type LexiconOp = "add" | "known" | "unknown" | "note" | "remove";

export interface LexiconOpPayload {
  mode: RunMode;
  confirmLive?: boolean;
  op: LexiconOp;
  word: string;
  note?: string;
}

/** Card origin reported in `GET /api/summary`. */
export type SummaryCardSource = "orca" | "inbox" | "demo";

export interface SummaryTopCard {
  id: string;
  source: SummaryCardSource;
  bot: string;
  title: string;
  /** Single-line summary of the decision, clipped to <= 120 chars. */
  ask: string;
  irreversible: boolean;
  expiresAt: number | null;
  updatedAt: number;
}

/** One pending card for the notification check. `title` / `ask` are absent when previews are off. */
export interface SummaryPendingCard {
  id: string;
  bot: string;
  title?: string;
  ask?: string;
  /** Present only when true. */
  irreversible?: true;
  /** Present only when the card has a deadline. */
  expiresAt?: number;
}

/**
 * Every card the owner may be notified about, not only the first few of `topCards`: a device compares
 * the ids with the ones it has announced to tell what is new. Older servers omit it.
 */
export interface SummaryPending {
  cards: SummaryPendingCard[];
  /**
   * False when a card source did not answer or the list was cut: a card missing from it may still be
   * waiting, so a device must not forget that it announced that card.
   */
  complete: boolean;
}

export interface SummaryActiveWork {
  bot: string;
  itemNumber?: number;
  title: string;
  status: "in_progress" | "running";
  detail?: string;
}

/** One unread chat channel entry in `GET /api/summary`. `channelLabel` / `text` are omitted when previews are off. */
export interface SummaryChatItem {
  agent: string;
  channelKey: string;
  channelLabel?: string;
  /** Opening of that channel's newest agent reply, plain text, at most 80 characters. */
  text?: string;
  at: number;
  /** Monotonic server-assigned sequence number of this channel's newest eligible unread reply (0 for legacy rows). */
  seq?: number;
}

/** `GET /api/summary` chat block (#411, for the Android app). Older servers omit it. */
export interface SummaryChat {
  totalUnread: number;
  /** Eligible unread channel count (distinct from `totalUnread`, which counts messages). Older servers omit it. */
  totalChannels?: number;
  latest: SummaryChatItem | null;
  /** Unread channels (newest first), bounded so `pending` keeps its 64 KiB budget. Older servers omit it. */
  channels?: SummaryChatItem[];
  /** True when every eligible unread channel is included in `channels` (false if truncated). */
  complete?: boolean;
  /** Newest reply timestamp among channels omitted when `complete` is false. Older servers omit it. */
  overflowLatestAt?: number;
  /** Current monotonic server reply sequence counter (`>= 0`, included even when `totalUnread === 0`). Older servers omit it. */
  serverSeq?: number;
  /** Highest `seq` among eligible unread channels omitted when `complete` is false. Older servers omit it. */
  overflowLatestSeq?: number;
}

/** Unified lightweight snapshot for Android widgets/notifications and Web UI status views (`GET /api/summary`). */
export interface SummaryResponse {
  latestCodex?: { itemNumber: number; title: string; receipt: CodexReceipt };
  chat?: SummaryChat;
  ok: true;
  pendingCount: number;
  urgentCount: number;
  topCards: SummaryTopCard[];
  pending?: SummaryPending;
  activeWork: SummaryActiveWork[];
  serverTime: number;
}

/** Reachability classification of the resolved live QR origin. */
export type ConnectQrReachability = "tailscale" | "remote" | "local_only";

/** Origin-only connection QR response (`GET /api/connect-qr`). Never contains tokens or credentials. */
export interface ConnectQrResponse {
  ok: true;
  url: string;
  svg: string;
  note: string;
  reachability: ConnectQrReachability;
  requiresTailscale: boolean;
  fallbackUsed: boolean;
}

/** Isolated 30-minute guest demo share status (`GET /api/demo-share/status` / `POST /api/demo-share/start`). */
export interface DemoShareStatusResponse {
  ok: true;
  active: boolean;
  url: string | null;
  svg: string | null;
  expiresAt: number | null;
  remainingSec: number;
  lanAvailable: boolean;
  note: string;
}

/** Guest demo share stop response (`POST /api/demo-share/stop`). */
export interface DemoShareStopResponse {
  ok: true;
  active: false;
}
