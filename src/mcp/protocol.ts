// SwipeDuck MCP bridge: JSON-RPC 2.0 message handling and the tools (no I/O of its own except
// HTTP calls to the SwipeDuck inbox through the injected `fetch`). The stdio transport is in ./index.ts.
//
// The same handler serves the stdio bridge (./index.ts) and the Streamable HTTP endpoint `/mcp` on the
// SwipeDuck server itself (src/server/mcp-http.ts, which injects an in-process `fetch`).
//
// Tools:
//   ask_owner         — POST /api/inbox/asks, then (wait: true) long-poll /wait (capped per RPC: default 45 s, override 5..120 s).
//   get_answer        — GET /api/inbox/asks/:id (or /wait when waitSeconds > 0, capped at the same per-RPC limit).
//
// Every piece of model-facing prose that mentions the per-RPC cap (initialize instructions, tool descriptions,
// the pending hint, readable results) is built from the handler's resolved cap, so an overridden
// SWIPEDUCK_MCP_MAX_WAIT_SECONDS never contradicts the advertised schema `maximum` or the runtime wait.
//   list_asks         — GET /api/inbox/asks with status/session/agent/limit filtering (newest first).
//   cancel_ask        — DELETE /api/inbox/asks/:id.
//   get_lexicon       — GET /api/inbox/lexicon (the owner's word list: gloss "unknown" words).
//   fill_lexicon_note — PATCH /api/inbox/lexicon (safely fill a pending （言い直し待ち） note only).
//   add_lexicon_word  — POST /api/inbox/lexicon (append one explicitly requested unknown word).
// Resources:
//   swipeduck://lexicon — the same lexicon as Markdown (LEXICON.md grammar).

import { envValue } from "../server/brand-env";
import { wikiHint } from "../server/wiki";
import { DEFAULT_PREAMBLE, defaultMcpLexiconSource, formatLexicon, isPendingNote, LexiconError, validateAddWordInput } from "../server/lexicon";
import { INBOX_FIELDS_MAX, INBOX_PROJECTABLE_FIELDS, INBOX_VIEW_MODES, type InboxProjectableField, type InboxViewMode } from "../shared/inbox-projection";
import type { ChatAttachment } from "../shared/agent-chat";
import { chatFirst, cleanNote, cleanWord } from "../shared/clarify";
import { isValidReactionEmoji } from "../shared/agent-chat";
import { isValidBotName } from "../shared/bot-name";
import { REQUEST_ID_RE, ACTION_IDS, type ActionOutcome } from "../shared/types";
import { validateAskKeys } from "../server/action-input";
import type { LexiconEntry, OptionOnSelect, OptionWake, ResolutionHandling } from "../shared/types";

export const MCP_SERVER_NAME = "swipeduck";
export const LEXICON_URI = "swipeduck://lexicon";
/** MCP "resource not found". */
export const RESOURCE_NOT_FOUND = -32002;

/** Newest first; an unknown requested version gets the newest (the client may then disconnect). */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;

/** JSON-RPC 2.0 error codes. */
export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;

/** Bounds for optional SWIPEDUCK_MCP_MAX_WAIT_SECONDS env override (5..120 s). */
export const RPC_WAIT_CAP_MIN_S = 5;
export const RPC_WAIT_CAP_MAX_S = 120;
/** Default maximum seconds a single MCP RPC call will block (safely below 60 s / 120 s / 180 s clients). */
export const MAX_RPC_WAIT_SECONDS = 45;
/** ask_owner default card lifetime on the phone (5 minutes); card lifetime still accepts 0..3600 s. */
export const ASK_TIMEOUT_DEFAULT_S = 300;
export const ASK_TIMEOUT_MAX_S = 3600;
/** get_answer default max waitSeconds per RPC call (call in a loop to keep waiting). */
export const GET_WAIT_MAX_S = MAX_RPC_WAIT_SECONDS;
/** list_asks default and maximum page size. */
export const LIST_LIMIT_DEFAULT = 20;
export const LIST_LIMIT_MAX = 100;
/** Optional idempotencyKey max length on ask_owner. */
export const IDEMPOTENCY_KEY_MAX = 128;
/** ask_owner sets `expiresAt` (card countdown) from timeoutSeconds when it waits at least this long. */
export const AUTO_EXPIRY_MIN_S = 5;
/** Long-poll slice & `notifications/progress` heartbeat interval (15 s: well inside 30 s / 60 s windows). */
export const WAIT_SLICE_MS = 15_000;
/** Backward-compatible alias for WAIT_SLICE_MS. */
export const WAIT_CHUNK_MS = WAIT_SLICE_MS;

/**
 * Resolves the per-RPC wait cap from `SWIPEDUCK_MCP_MAX_WAIT_SECONDS` (string) or a programmatic number
 * (`createApp({ mcpMaxWaitSeconds })`): floored and clamped to 5..120, default 45.
 * Missing, blank, non-numeric, or non-finite values fall back safely to MAX_RPC_WAIT_SECONDS.
 */
export function resolveMaxRpcWaitSeconds(raw: string | number | null | undefined = envValue("MCP_MAX_WAIT_SECONDS")): number {
  if (raw === undefined || raw === null) return MAX_RPC_WAIT_SECONDS;
  if (typeof raw !== "number" && typeof raw !== "string") return MAX_RPC_WAIT_SECONDS;
  const trimmed = String(raw).trim();
  if (!trimmed) return MAX_RPC_WAIT_SECONDS;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return MAX_RPC_WAIT_SECONDS;
  return Math.min(Math.max(RPC_WAIT_CAP_MIN_S, Math.floor(n)), RPC_WAIT_CAP_MAX_S);
}

/** Hint returned when a wait slice ends while the card stays open on SwipeDuck (built from the resolved cap). */
export function pendingWaitHint(capS: number = MAX_RPC_WAIT_SECONDS): string {
  return `Owner has not answered yet. Card remains open on SwipeDuck. Call get_answer({ askId, waitSeconds: ${capS} }) (or pass view: "minimal" for compact output) to keep waiting without re-sending.`;
}

/** Universal MCP initialize instructions (60 s / 120 s / 180 s hosts), built from the resolved per-RPC cap. */
export function mcpInstructions(capS: number = MAX_RPC_WAIT_SECONDS): string {
  return (
    "SwipeDuck puts your decision questions on the owner's phone as swipe cards. " +
    "Universal timeout safety (60 s / 120 s / 180 s MCP clients — Zed, Claude Code, Codex, Cursor, Grok Build, OpenCode, Cline, Windsurf, Antigravity, etc.): " +
    `prefer ask_owner(..., wait: false, idempotencyKey: "...") to receive askId immediately, then call get_answer({ askId, waitSeconds: ${capS} }) in a loop until settled. ` +
    `Even with wait: true, a single RPC call blocks at most ${capS} s (while keeping the full card lifetime, default ${ASK_TIMEOUT_DEFAULT_S} s / max ${ASK_TIMEOUT_MAX_S} s, open on the deck) and cleanly returns { status: "pending", askId, expiresAt, waitedSeconds, hint } without cancelling the card. ` +
    'After any restart, disconnect, or timeout, call list_asks({ session, status: "pending" }) (or status: "all") to recover askId and inspect answers without creating duplicate cards. ' +
    'Pass view: "minimal" (or fields) to get_answer / list_asks for compact low-token responses. ' +
    "If a call fails because SwipeDuck is temporarily unreachable (restart, sleep/wake), retry it after a few seconds with the same idempotencyKey; it never creates a duplicate card."
  );
}

/** Default-cap (45 s) hint, kept for callers that do not hold a handler instance. */
export const PENDING_WAIT_HINT = pendingWaitHint(MAX_RPC_WAIT_SECONDS);
/** Default-cap (45 s) initialize instructions, kept for callers that do not hold a handler instance. */
export const MCP_INSTRUCTIONS = mcpInstructions(MAX_RPC_WAIT_SECONDS);

const ASK_ID_RE = /^[0-9a-f]{24}$/;

export type JsonRpcId = string | number;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: JsonRpcId | null;
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpConfig {
  /** SwipeDuck base URL (http/https). An invalid URL is reported by every tool call. */
  baseUrl: string;
  /** Returns the inbox token, or null when none is configured (read per call: the server may mint it later). */
  readToken: () => string | null;
  /** Default agent label for ask_owner and source for add_lexicon_word (SWIPEDUCK_AGENT_NAME). */
  agentName?: string;
  version: string;
  fetch?: typeof fetch;
  /** Sends a notification to the client (progress). */
  notify?: (msg: { jsonrpc: "2.0"; method: string; params: unknown }) => void;
  /** Diagnostics (stderr only; never stdout). */
  log?: (msg: string) => void;
  /** Override MAX_RPC_WAIT_SECONDS (env SWIPEDUCK_MCP_MAX_WAIT_SECONDS or tests). */
  maxRpcWaitSeconds?: number;
  /** Override WAIT_SLICE_MS long-poll / progress heartbeat interval (tests only). */
  waitSliceMs?: number;
}

// ---------------------------------------------------------------------------
// Tool schemas
// ---------------------------------------------------------------------------

const OPTION_SCHEMA = {
  type: "object",
  properties: {
    label: { type: "string", description: "Short answer label shown on the swipe edge." },
    action: {
      type: "object",
      description: "Explicit server action. Item actions require itemId and expectedVersion, cancel requires reason and wait requires note. Merge requires repo, prNumber and expectedHeadSha. Presets require presetId. Check handling before acting on the answer.",
      properties: {
        id: { type: "string", enum: ACTION_IDS },
        onSelect: { type: "string", enum: ["none", "done"] },
        itemId: { type: "integer", minimum: 1 }, expectedVersion: { type: "integer", minimum: 1 },
        note: { type: "string", maxLength: 200 }, reason: { type: "string", maxLength: 200 },
        repo: { type: "string" }, prNumber: { type: "integer", minimum: 1 },
        expectedHeadSha: { type: "string", pattern: "^[0-9a-fA-F]{40}$" },
        method: { type: "string", enum: ["squash", "merge", "rebase"] }, deleteBranch: { type: "boolean" },
        presetId: { type: "string" },
        params: { type: "object", description: "String values by server-defined parameter name.",
          properties: { target: { type: "string", description: "Only if declared in this preset." } }, additionalProperties: { type: "string" } },
      },
      required: ["id"],
      additionalProperties: false,
    },
    detail: {
      type: "string",
      description:
        "Optional layer-2 detail: `起きること: … ／ Bot: … ／ あなた: … ／ 戻せる` or `戻せない（理由）` (English: `Effect: … ／ Agent: … ／ You: … ／ Reversible` or `Irreversible (reason)`). An irreversible option with a reason turns the card red and needs a 0.65 s hold. Or use the structured fields below.",
    },
    change: { type: "string", description: "What changes if this is chosen, starting with the subject: whose what becomes what (e.g. \"Readers see 10 articles on the home screen instead of 5\"). One short line." },
    pros: { type: "string", description: "The upside of this option. One short line." },
    cons: { type: "string", description: "The downside of this option. One short line." },
    effort: { type: "string", description: "Time or work this option takes (e.g. \"30 min\", \"none\")." },
    effect: { type: "string", description: "What happens if this is chosen." },
    agentDoes: { type: "string", description: "What you (the agent) will do." },
    youDo: { type: "string", description: "What the owner has to do by hand (empty = nothing)." },
    reversible: { type: "boolean", description: "Whether the choice can be undone (true = reversible, false = irreversible). onTimeout: \"recommended\" applies the recommended option at the deadline only when it has reversible: true (or 戻せる / Reversible in detail) and no words saying it cannot be undone." },
    why: { type: "string", description: "Why it cannot be undone (required for a red, hold-to-confirm card)." },
    wake: {
      type: "string",
      enum: ["default", "immediate", "none"],
      description: "Optional wake policy when selected without a note/comment/clarify (\"none\" records the choice with 0-token handling: \"record_only\"; any owner note, comment, or clarify always upgrades to \"action_required\").",
    },
    onSelect: {
      type: "string",
      enum: ["none", "done"],
      description: "Optional completion intent paired with wake: \"none\" (\"done\" marks the choice as a completed record).",
    },
  },
  required: ["label"],
} as const;

const VIEW_SCHEMA = {
  type: "string",
  enum: ["minimal", "standard", "full"],
  description: "Optional response projection. \"minimal\" omits question echo and redundant JSON in content text (~90% smaller). Omit for full legacy output.",
} as const;

const FIELDS_SCHEMA = {
  type: "array",
  items: { type: "string", enum: [...INBOX_PROJECTABLE_FIELDS] },
  minItems: 1,
  maxItems: INBOX_FIELDS_MAX,
  description: "Optional list of fields to project (e.g. [\"id\", \"status\", \"answers\", \"note\", \"handling\", \"answeredAt\"]).",
} as const;

const MULTI_SCHEMA = {
  type: "boolean",
  description:
    "Let the owner pick several options in one reply (checkboxes; needs at least 2 options). " +
    "That answer then has option: null, label = the labels joined with \", \", plus multi: true, options: number[] (agent order) and labels: string[].",
} as const;

const CODE_SCHEMA = {
  type: "object",
  properties: {
    label: { type: "string", description: "Caption, e.g. a file name." },
    lang: { type: "string", description: "Language hint, e.g. diff, ts, json." },
    content: { type: "string", description: "The code or diff (shown as plain text)." },
  },
  required: ["content"],
} as const;

const TERM_SCHEMA = {
  type: "object",
  properties: { word: { type: "string" }, note: { type: "string", description: "Plain explanation of the word." } },
  required: ["word", "note"],
} as const;

const ASK_ID_SCHEMA = { type: "string", description: "The askId returned by ask_owner.", pattern: "^[0-9a-f]{24}$" } as const;

/** Tool definitions whose wait-cap prose and get_answer `waitSeconds.maximum` use `capS` (the resolved per-RPC cap). */
export function buildTools(capS: number = MAX_RPC_WAIT_SECONDS) {
  return [
  {
    name: "ask_owner",
    title: "Ask the owner on SwipeDuck",
    description:
      "Puts a decision card on the owner's SwipeDuck (a phone swipe deck) and, by default, waits for the answer. " +
      "Use it whenever you need a human decision: options become swipe edges (option 1 = right/recommended, then left, up, down; 5+ become tap rows). " +
      "Write `decide` (one sentence: what is being decided), `stopped` (what is blocked) and `reassurance` so the card reads without context. " +
      "Supplying `terms: [{ word, note }]` also automatically fills matching pending (（言い直し待ち）) entries in the owner's lexicon. " +
      `Single-RPC wait safety (universal across 60 s, 120 s, and 180 s MCP clients): even when wait: true and timeoutSeconds is 300 (default 5 min card lifetime, up to 3600 s), one RPC call waits at most ${capS} s (server cap; configurable via SWIPEDUCK_MCP_MAX_WAIT_SECONDS, 5..120 s) and cleanly returns { status: "pending", askId, expiresAt, waitedSeconds, hint } without cancelling the card. ` +
      `Prefer ask_owner(..., wait: false, idempotencyKey: "...") to get askId immediately, then loop get_answer({ askId, waitSeconds: ${capS} }), and call list_asks({ session, status: \"pending\" }) to recover askId after any restart or timeout. ` +
      "Returns status answered | clarify | comment | cancelled | pending. On clarify, follow clarify.request and ask again; if it asks for a reply in chat, do that first. " +
      "When options differ, fill change / pros / cons / effort on each option (change = whose what becomes what): the card shows them as a comparison table, which is faster to decide from than prose. " +
      "SwipeDuck checks a question before the owner sees it: attach an image or video (or pass before and after) when the owner has to judge how something looks, and say what changes for each option (change, or detail / effect). When you ask the owner to look at a screen, give a full https:// URL a phone can open (not localhost or a bare :port), and never attach .md files. A question that breaks these comes back once with status sent_back and the fix; correct it and call ask_owner again. " +
      "With 2+ questions the owner may answer any question in their own words: that answer has option: null, kind/via \"comment\" and the text in label/comment. A status comment on a multi-question ask carries comment.questionContext { index, total, prompt }. " +
      "With multi: true (top level or per question) the owner may check several options; that answer has option: null, label \"A, B\", multi: true, options and labels (multiBy says who made it multi: ask / hint / owner). " +
      "Set onTimeout to say what happens if the owner does not reply before the card's deadline (the card shows it under the decision): \"stop\" (withdraw the card; you stop this work), \"recommended\" (answer with the recommended option of every question; needs an explicit recommended on each, and goes ahead only when each recommended option has reversible: true (or 戻せる / Reversible) and no words such as 取り消せない / cannot be undone — otherwise the ask is accepted with a warning and stops at the deadline instead; applied 10 s after the deadline so a last-moment owner answer still wins, see defaultAt), \"cancel\" (same as cancelOnTimeout: true) or \"renotify\" (send one reminder push notification when the deadline passes and keep the card pending on the deck). " +
      "Set optional priority (\"high\" | \"normal\" | \"low\", default \"normal\") to hint notification urgency: \"high\" bypasses owner batching and notifies immediately, \"low\" stays on the deck without triggering a push notification. " +
      "Then the result has reason: \"expired\" and appliedDefault { action, requested, instead?, answers? }; a recommended default comes back as status answered with via: \"default\", stop and cancel as status cancelled. Without onTimeout the card keeps waiting after its deadline, as before.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Card title (one line, max 200 chars)." },
        agent: { type: "string", description: "Your display name on the deck (default: SWIPEDUCK_AGENT_NAME or \"Agent\")." },
        decide: { type: "string", description: "決めること: one sentence describing the decision." },
        stopped: { type: "string", description: "止まっているもの: what is blocked until the owner answers." },
        reassurance: { type: "string", description: "安心材料: why this is safe / what is not at risk." },
        before: { type: "string", description: "How it is now, in one line. With `after`, shown side by side on the card; use for a change the owner has to picture when you have no screenshot." },
        after: { type: "string", description: "How it will be, in one line (pair with `before`)." },
        context: { type: "string", description: "Original longer text (layer 3, shown on tap)." },
        terms: { type: "array", items: TERM_SCHEMA, maxItems: 12, description: "用語: words the owner may not know." },
        question: { type: "string", description: "Single question prompt (use with options)." },
        options: { type: "array", items: OPTION_SCHEMA, description: "Answer options for the single question." },
        recommended: { type: "integer", minimum: 0, description: "Index of the recommended option (placed on the right edge)." },
        multi: MULTI_SCHEMA,
        questions: {
          type: "array",
          maxItems: 8,
          description: "Multiple questions answered in one go (sequence card). Use instead of question/options.",
          items: {
            type: "object",
            properties: { prompt: { type: "string" }, options: { type: "array", items: OPTION_SCHEMA }, recommended: { type: "integer", minimum: 0 }, multi: MULTI_SCHEMA },
            required: ["prompt"],
          },
        },
        media: {
          type: "array",
          description: "Local files to show (absolute paths under the server's media roots: images, video, audio, PDF).",
          items: { type: "object", properties: { path: { type: "string" }, name: { type: "string" } }, required: ["path"] },
        },
        links: {
          type: "array",
          description: "http(s) links shown as pills.",
          items: { type: "object", properties: { kind: { type: "string" }, title: { type: "string" }, url: { type: "string" } }, required: ["url"] },
        },
        session: { type: "string", description: "Session / thread title shown as a pill on the card (also filterable via list_asks)." },
        doneMeans: { type: "string", description: "What 'done' means for this work item." },
        code: { type: "array", items: CODE_SCHEMA, maxItems: 8, description: "Code / diff blocks shown on the card (fenced ``` blocks in context work too)." },
        idempotencyKey: {
          type: "string",
          minLength: 1,
          maxLength: IDEMPOTENCY_KEY_MAX,
          description:
            "Optional deduplication key (1..128 chars), scoped per declared agent name (case-insensitive; defaults to SWIPEDUCK_AGENT_NAME or \"Agent\") across active and retained settled asks (last 500). Reusing a key returns the existing non-cancelled ask (deduplicated: true) instead of creating a duplicate card; cancelled asks may be re-created.",
        },
        expiresAt: { type: "number", description: "Epoch ms for card expiry (countdown on the card). Default with wait or timeoutSeconds >= 5: now + timeoutSeconds." },
        wait: {
          type: "boolean",
          default: true,
          description: `Wait up to min(timeoutSeconds, ${capS}) s in this call (default true; cap configurable via SWIPEDUCK_MCP_MAX_WAIT_SECONDS). Set wait: false to get askId immediately and poll with get_answer({ askId, waitSeconds: ${capS} }).`,
        },
        timeoutSeconds: {
          type: "number",
          default: ASK_TIMEOUT_DEFAULT_S,
          minimum: 0,
          maximum: ASK_TIMEOUT_MAX_S,
          description: `Card lifetime on the phone in seconds (default 300 = 5 min, max 3600; 0 = no card expiry and cannot be combined with cancelOnTimeout: true). Card expiry uses full timeoutSeconds, while a single RPC call blocks at most ${capS} s and cleanly returns status: "pending" with askId if still open.`,
        },
        cancelOnTimeout: {
          type: "boolean",
          default: false,
          description: `Withdraw the card if the full card timeout (expiresAt) elapses unanswered (default false; needs timeoutSeconds > 0). Never cancels early when a ${capS} s RPC wait slice ends while expiresAt is still in the future. Same as onTimeout: "cancel".`,
        },
        onTimeout: {
          type: "string",
          enum: ["stop", "recommended", "renotify", "cancel"],
          description:
            "What SwipeDuck does by itself when the card's deadline (timeoutSeconds / expiresAt) passes unanswered. Omit to keep the card waiting. " +
            "\"stop\": withdraw the card (status cancelled, reason expired) and you stop. \"recommended\": answer with each question's recommended option (status answered, via default); refused unless every question has an explicit recommended, and applied only when each recommended option has reversible: true (or 戻せる / Reversible) with no words saying it cannot be undone; otherwise it stops instead, with a warning. \"cancel\": withdraw (= cancelOnTimeout: true). \"renotify\": send one reminder push notification to the owner at the deadline and keep the card waiting on the deck. " +
            "timeoutSeconds is capped at 3600 here; for a longer deadline send expiresAt (epoch ms, up to 7 days ahead).",
        },
        priority: {
          type: "string",
          enum: ["high", "normal", "low"],
          description:
            "Optional push notification priority (default \"normal\"). \"high\": bypass owner batching and notify immediately. \"normal\": follow owner batching settings (irreversible or soon-expiring cards still notify immediately). \"low\": routine report — still shown on the deck, never rings a push notification or counts toward batching.",
        },
      },
      required: ["title"],
    },
  },
  {
    name: "get_answer",
    title: "Get the owner's answer",
    description:
      "Reads the status of an ask created by ask_owner. Non-blocking when waitSeconds is omitted or 0. " +
      `With waitSeconds > 0 (recommended ${capS}; any value above the server's RPC cap — ${capS} s on this server, configurable via SWIPEDUCK_MCP_MAX_WAIT_SECONDS — is capped so 60 s / 120 s / 180 s MCP hosts never abort), waits for the owner and returns { status: \"pending\", askId, expiresAt, waitedSeconds, hint } cleanly if still unanswered.`,
    inputSchema: {
      type: "object",
      properties: {
        askId: ASK_ID_SCHEMA,
        waitSeconds: {
          type: "number",
          default: 0,
          minimum: 0,
          maximum: capS,
          description: `Seconds to wait for an answer (default 0 = immediate read; recommended ${capS} when polling; capped at ${capS} s per RPC call on this server).`,
        },
        view: VIEW_SCHEMA,
        fields: FIELDS_SCHEMA,
      },
      required: ["askId"],
    },
  },
  {
    name: "list_asks",
    title: "List SwipeDuck asks",
    description:
      "Lists recent SwipeDuck asks newest-first so you can recover askId or inspect answers after any timeout, disconnect, or server restart without re-sending duplicate cards. " +
      `Follow up with get_answer({ askId, waitSeconds: ${capS} }) to wait for (at most ${capS} s per call) or read any ask in full. ` +
      "Supports filtering by status (\"pending\" | \"answered\" | \"cancelled\" | \"all\", default \"all\"), session (case-insensitive substring match), agent (case-insensitive substring match), and limit (1..100, default 20).",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["pending", "answered", "cancelled", "all"],
          default: "all",
          description: 'Filter by status (default "all"). "answered" returns all resolved asks (answered, clarify, comment; also a recommended default applied at the deadline). "cancelled" returns withdrawn asks (by you, or at the deadline: reason "expired").',
        },
        session: { type: "string", description: "Optional case-insensitive substring filter matched against the ask's session." },
        agent: { type: "string", description: "Optional case-insensitive substring filter matched against the ask's agent name." },
        limit: { type: "integer", default: LIST_LIMIT_DEFAULT, minimum: 1, maximum: LIST_LIMIT_MAX, description: "Maximum number of asks to return, newest first (default 20, clamped 1..100)." },
        view: VIEW_SCHEMA,
        fields: FIELDS_SCHEMA,
      },
    },
  },
  {
    name: "cancel_ask",
    title: "Withdraw an ask",
    description: "Removes a pending card from the owner's deck (for example after you no longer need the decision). An already answered ask is returned unchanged.",
    inputSchema: { type: "object", properties: { askId: ASK_ID_SCHEMA }, required: ["askId"] },
  },
  {
    name: "get_lexicon",
    title: "Read the owner's lexicon",
    description:
      "Returns the owner's word list from SwipeDuck. Words under \"unknown\" are ones the owner did not understand: explain or replace them before you use them in a question. Words under \"known\" need no gloss.",
    inputSchema: {
      type: "object",
      properties: { section: { type: "string", enum: ["all", "unknown", "known"], default: "all", description: "Which words to return (default all)." } },
    },
  },
  {
    name: "fill_lexicon_note",
    title: "Fill a pending lexicon explanation",
    description:
      "Fills a pending (（言い直し待ち）) explanation for a word already in the owner's lexicon. " +
      "Will never overwrite an existing explanation, change known/unknown status, or add unrelated words.",
    inputSchema: {
      type: "object",
      properties: {
        word: { type: "string", maxLength: 40, description: "Existing word in the owner's lexicon (max 40 chars)." },
        note: { type: "string", maxLength: 200, description: "Plain explanation of the term (max 200 chars; must not be a pending placeholder)." },
      },
      required: ["word", "note"],
    },
  },
  {
    name: "add_lexicon_word",
    title: "Add a new unknown word to the owner's lexicon",
    description:
      "Registers a brand-new unknown term (with a plain explanation) under 'unknown' (知らない言葉) in the owner's lexicon. Call this ONLY when the owner explicitly asks to add a term or indicates they do not know it—never bulk-add speculative words. Never overwrites existing entries, never bumps counts, and never demotes already-known words. If the word already exists with a pending （言い直し待ち） note, use fill_lexicon_note instead.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        word: {
          type: "string",
          minLength: 1,
          maxLength: 40,
          description: "New technical term or jargon to register under 'unknown' (1..40 chars, single line, no Markdown/bracket delimiters or secrets).",
        },
        note: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description: "Plain 1-line explanation of the term in the owner's language (1..200 chars; must not be a pending placeholder like '（言い直し待ち）' and must not contain secrets).",
        },
        source: {
          type: "string",
          minLength: 1,
          maxLength: 40,
          description: "Optional origin label such as 'project-a#12' or 'AgentName#12' (1..40 chars, single line). Defaults to SWIPEDUCK_AGENT_NAME when configured, otherwise 'MCP'.",
        },
      },
      required: ["word", "note"],
    },
  },
  {
    name: "react_chat",
    title: "React to a chat message",
    description: "Replace the single emoji on a SwipeDuck message or remove your own matching reaction. Omit messageId for the latest owner message in a single active channel. Supply channel when several are open.",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: {
        agent: { type: "string", description: "Your agent name, if not configured." },
        channel: { type: "string", description: "Inbox channelId or SwipeDuck channel key." },
        messageId: { type: "string", description: "Target message ID." },
        emoji: { type: "string", description: "One emoji." },
        action: { type: "string", enum: ["add", "remove"] },
      },
      required: ["emoji"],
    },
  },
  ] as const;
}

/** Default-cap (45 s) tool list, kept for callers that do not hold a handler instance. */
export const TOOLS = buildTools(MAX_RPC_WAIT_SECONDS);

export const RESOURCES = [
  {
    uri: LEXICON_URI,
    name: "Owner Lexicon",
    title: "Owner Lexicon",
    mimeType: "text/markdown",
    description: "Words the owner does not know (gloss them) and words they already know, in LEXICON.md format.",
  },
] as const;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** A JSON-RPC protocol error (invalid params etc.). */
export class RpcError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}

/** A tool execution failure: returned as a tool result with isError: true (the model can read it). */
export class ToolError extends Error {}

/** The server's question gate sent the question back instead of creating a card (HTTP 422 `question_gate`). */
class QuestionGateToolError extends ToolError {
  constructor(
    message: string,
    readonly gate: unknown,
  ) {
    super(message);
  }
}

/**
 * A transient SwipeDuck outage (connection refused / reset, DNS hiccup, HTTP 502/503/504 while the server
 * restarts or the machine wakes from sleep). Reported as isError: true with `retryable: true`; long-polls
 * retry it internally until their deadline instead of failing the whole call.
 */
export class TransientToolError extends ToolError {}

/** HTTP statuses that mean "SwipeDuck (or a proxy in front of it) is momentarily unavailable". */
export const TRANSIENT_HTTP_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);
/** Delay between internal retries of a transiently failing long-poll slice. */
export const TRANSIENT_RETRY_MS = 1_000;

/** Model-facing recovery guidance appended to every transient failure. */
export const TRANSIENT_RETRY_GUIDANCE =
  "This is usually temporary (SwipeDuck restarting, or the machine waking from sleep). Retry the same call in a few seconds: " +
  "ask_owner is safe to retry with the same idempotencyKey (it never creates a duplicate card), and " +
  'list_asks({ status: "pending" }) recovers the askId of any card that was already created.';

/** Validates SWIPEDUCK_URL: http(s) only, no user:password. Returns the base without a trailing slash. */
export function parseBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ToolError(`SWIPEDUCK_URL is not a valid URL. Set it to the SwipeDuck server, e.g. http://127.0.0.1:4177`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ToolError(`SWIPEDUCK_URL must be http:// or https:// (got ${url.protocol})`);
  if (url.username || url.password) throw new ToolError("SWIPEDUCK_URL must not contain user:password; the inbox token is read from SWIPEDUCK_INBOX_TOKEN or the token file");
  url.search = "";
  url.hash = "";
  return url.href.replace(/\/+$/, "");
}

// ---------------------------------------------------------------------------
// Result formatting
// ---------------------------------------------------------------------------

interface AskView {
  id: string;
  cardId: string;
  itemNumber: number;
  agent: string;
  title: string;
  status: string;
  createdAt?: number;
  updatedAt?: number;
  session?: string;
  expiresAt?: number;
  cancelOnExpiry?: boolean;
  onTimeout?: string;
  defaultAt?: number;
  renotifiedAt?: number;
  priority?: string;
  idempotencyKey?: string;
  resolution: null | {
    status: string;
    summary: string;
    answers?: Array<{
      q: number;
      prompt: string;
      option: number | null;
      label: string;
      kind: string;
      via?: string;
      comment?: string;
      attachments?: Array<{ id: string; name: string; mime: string; kind: string; size: number; url?: string }>;
      multi?: boolean;
      options?: number[];
      labels?: string[];
      multiBy?: string;
    }>;
    clarify?: { reason: string; reasons?: string[]; visualStyle?: string; lang?: string; reasonText: string; request?: string; unknownTerms: string[]; note: string | null; attachments?: ChatAttachment[] };
    comment?: {
      text: string;
      chips: string[];
      questionContext?: { index: number; total: number; prompt?: string };
      attachments?: Array<{ id: string; name: string; mime: string; kind: string; size: number; url?: string }>;
    };
    note?: string | null;
    held?: boolean;
    via?: string;
    reason?: string;
    appliedDefault?: { action: string; requested: string; instead?: string; answers?: unknown[] };
    handling?: ResolutionHandling;
    actionOutcome?: ActionOutcome;
    wakeTriggered?: boolean;
    onSelect?: OptionOnSelect;
    readBackAt?: number | null;
    answeredAt: number;
  };
}

/** Plain-English reason a deadline default differs from the requested one. */
function insteadText(instead: string | undefined): string {
  if (instead === "irreversible") return " (the recommended option cannot be undone, so it was not applied without the owner)";
  if (instead === "renotify") return " (renotify is not available yet)";
  if (instead === "no_recommendation") return " (no recommended option)";
  if (instead === "reversible_unconfirmed") return " (the recommended option does not say it can be undone, so it was not applied without the owner)";
  return "";
}

function listAttachments(ask: AskView) {
  const r = ask.resolution;
  if (!r || ask.status === "pending") return [];
  const files = [
    ...(r.clarify?.attachments ?? []).map(file => ({ file, q: undefined })),
    ...(r.comment?.attachments ?? []).map(file => ({ file, q: r.comment?.questionContext?.index })),
    ...(r.answers ?? []).flatMap(answer => (answer.attachments ?? []).map(file => ({ file, q: answer.q }))),
  ];
  return files.map(({ file: { id, name, mime, kind, size }, q }) => ({
    id, name, mime, kind, size, url: `/api/inbox/attachments/${id}`,
    ...(q !== undefined ? { q } : {}),
  }));
}

/** `term+visual`; just `reason` for asks settled before `reasons` existed. */
function reasonCodes(c: { reason?: unknown; reasons?: unknown } | undefined): string {
  if (Array.isArray(c?.reasons) && c.reasons.length) return c.reasons.join("+");
  return typeof c?.reason === "string" ? c.reason : "unclear";
}

/** Concise one-line summary for list_asks (null while pending). */
export function answerSummaryFor(ask: AskView, attachments = listAttachments(ask)): string | null {
  const r = ask.resolution;
  if (!r || ask.status === "pending") return null;
  let text: string;
  switch (ask.status) {
    case "answered": {
      const labels = (r.answers ?? []).map((a) => a.label).filter(Boolean).join(" / ");
      const base = labels || r.summary;
      text = r.note ? `${base} — ${r.note}` : base;
      if (r.reason === "expired") text = `Expired: recommended applied — ${text}`;
      break;
    }
    case "clarify": {
      const c = r.clarify;
      const terms = c?.unknownTerms.length ? ` [${c.unknownTerms.join(", ")}]` : "";
      const note = c?.note ? ` — ${c.note}` : "";
      text = c ? `clarify (${reasonCodes(c)}: ${c.reasonText})${terms}${note}` : r.summary;
      break;
    }
    case "comment": {
      const c = r.comment;
      const qc = c?.questionContext && c.questionContext.total > 1 ? `Q${c.questionContext.index + 1}/${c.questionContext.total}` : "";
      text = [qc, ...(c?.chips ?? []), c?.text ?? ""].filter(Boolean).join(" / ") || r.summary;
      break;
    }
    case "cancelled":
      text = r.reason === "expired" ? `Expired (no answer): ${r.appliedDefault?.action === "cancel" ? "withdrawn" : "stop"}${insteadText(r.appliedDefault?.instead)}` : "Cancelled (no answer)";
      break;
    default:
      text = r.summary;
  }
  // Keep the count visible even when a long answer hits the one-line limit.
  if (attachments.length) {
    text = `Attachments (${attachments.length}): ${attachments.map(a => a.name).join(", ")}${text ? ` — ${text}` : ""}`;
  }
  const oneLine = String(text ?? "").replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!oneLine) return null;
  return oneLine.length > 240 ? `${oneLine.slice(0, 239)}…` : oneLine;
}

export function structuredFor(
  ask: AskView,
  extra: Record<string, unknown> = {},
  opts: { omitSummary?: boolean } = {},
): Record<string, unknown> {
  const r = ask.resolution;
  return {
    askId: ask.id,
    cardId: ask.cardId,
    itemNumber: ask.itemNumber,
    title: ask.title,
    status: ask.status,
    ...(ask.expiresAt !== undefined ? { expiresAt: ask.expiresAt } : {}),
    ...(ask.idempotencyKey ? { idempotencyKey: ask.idempotencyKey } : {}),
    ...extra,
    ...(r?.answers ? { answers: r.answers } : {}),
    ...(r?.clarify ? { clarify: r.clarify } : {}),
    ...(r?.comment ? { comment: r.comment } : {}),
    ...(r && r.note !== undefined ? { note: r.note } : {}),
    ...(r?.held !== undefined ? { held: r.held } : {}),
    ...(r?.via ? { via: r.via } : {}),
    ...(r?.reason ? { reason: r.reason } : {}),
    ...(r?.appliedDefault ? { appliedDefault: r.appliedDefault } : {}),
    ...(ask.onTimeout ? { onTimeout: ask.onTimeout } : {}),
    ...(ask.status === "pending" && typeof ask.defaultAt === "number" ? { defaultAt: ask.defaultAt } : {}),
    ...(typeof ask.renotifiedAt === "number" ? { renotifiedAt: ask.renotifiedAt } : {}),
    ...(ask.priority ? { priority: ask.priority } : {}),
    ...(r?.handling ? { handling: r.handling } : {}),
    ...(r?.actionOutcome ? { actionOutcome: r.actionOutcome } : {}),
    ...(r?.wakeTriggered !== undefined ? { wakeTriggered: r.wakeTriggered } : {}),
    ...(r?.onSelect ? { onSelect: r.onSelect } : {}),
    ...(r && r.readBackAt !== undefined ? { readBackAt: r.readBackAt } : {}),
    ...(r ? { answeredAt: r.answeredAt, ...(opts.omitSummary ? {} : { summary: r.summary }) } : {}),
  };
}

export function readableFor(ask: AskView, opts: { timedOut?: boolean; waitSliceEnded?: boolean; capS?: number } = {}): string {
  const capS = opts.capS ?? MAX_RPC_WAIT_SECONDS;
  const head = `SwipeDuck ask #${ask.itemNumber} "${ask.title}" (askId ${ask.id})`;
  const r = ask.resolution;
  switch (ask.status) {
    case "answered": {
      const lines = [
        r?.reason === "expired"
          ? `${head}: the owner did NOT answer before the deadline; the card's default (onTimeout: "recommended") applied the recommended option. Proceed with it.`
          : `${head}: the owner answered.`,
      ];
      if (r?.actionOutcome) lines.push(r.actionOutcome.status === "executed"
        ? "The server completed this action. Do not repeat it."
        : "Handle this answer. Verify live state before taking any action.");
      for (const a of r?.answers ?? []) {
        // A per-question free comment: the owner's own words (and/or attachments), not one of your options.
        if (a.via === "comment" || a.kind === "comment") {
          lines.push(`- ${a.prompt} → [free comment] ${a.comment || a.label}`);
          if (a.attachments?.length) {
            const files = a.attachments
              .map((att) => {
                const url = att.url?.startsWith("/api/inbox/attachments/") ? att.url : `/api/inbox/attachments/${att.id}`;
                return `${att.name} (${att.mime}, ${att.size} bytes, ${url})`;
              })
              .join("; ");
            lines.push(`  Attachments: ${files}`);
          }
        }
        else if (a.multi && Array.isArray(a.options)) {
          const by = a.multiBy === "owner" ? " chosen by the owner — the question was single-select" : a.multiBy === "hint" ? " — the prompt's wording allowed several" : "";
          lines.push(`- ${a.prompt} → ${a.label} (options ${a.options.join(", ")}; multi-select${by})`);
        } else lines.push(`- ${a.prompt} → ${a.label}${a.option !== null ? ` (option ${a.option})` : ` (${a.kind})`}`);
      }
      if ((r?.answers ?? []).some((a) => a.via === "comment" || a.kind === "comment")) {
        lines.push("Some questions were answered in the owner's own words ([free comment]); treat that text as the answer to that question.");
      }
      if (r?.note) lines.push(`Owner's note: ${r.note}`);
      if (r?.held) lines.push("The owner confirmed an irreversible choice with the hold.");
      return lines.join("\n");
    }
    case "clarify": {
      const c = r?.clarify;
      const lines = [`${head}: the owner did NOT decide; ${c && chatFirst(c) ? "they want to hear what you think" : "they asked you to rephrase"} (${reasonCodes(c)}: ${c?.reasonText ?? ""}).`];
      if (c?.unknownTerms.length) {
        lines.push(`Unknown words: ${c.unknownTerms.join(", ")} (explain or replace them; pass terms: [{ word, note }] on ask_owner or call fill_lexicon_note to fill pending lexicon entries).`);
      }
      if (c?.attachments?.length) lines.push(formatConciseAttachments(c.attachments));
      if (c?.note) lines.push(`Owner's note: ${c.note}`);
      const ask = c && chatFirst(c) ? "Share your view in chat and call ask_owner again with choices without waiting for a reply" : "Fix it as follows and call ask_owner again";
      lines.push(c?.request ? `${ask}:\n${c.request}` : "Rewrite the question in plainer words and call ask_owner again.");
      const hint = c && wikiHint(c);
      if (hint) lines.push(hint);
      return lines.join("\n");
    }
    case "comment": {
      const qc = r?.comment?.questionContext;
      const about = qc && qc.total > 1 ? `About question ${qc.index + 1}/${qc.total}${qc.prompt ? ` "${qc.prompt}"` : ""}.\n` : "";
      const attLine = r?.comment?.attachments?.length
        ? `\nAttachments: ${r.comment.attachments
            .map((att) => {
              const url = att.url?.startsWith("/api/inbox/attachments/") ? att.url : `/api/inbox/attachments/${att.id}`;
              return `${att.name} (${att.mime}, ${att.size} bytes, ${url})`;
            })
            .join("; ")}`
        : "";
      return `${head}: the owner replied with a comment instead of choosing.\n${about}${r?.comment?.chips.length ? `Quick instructions: ${r.comment.chips.join(" / ")}\n` : ""}${r?.comment?.text ?? ""}${attLine}`.trim();
    }
    case "cancelled":
      if (r?.reason === "expired") {
        return r.appliedDefault?.action === "cancel"
          ? `${head}: expired — the deadline passed without an answer and the card was withdrawn (onTimeout: "cancel").`
          : `${head}: expired — the deadline passed without an answer; the card's default is "stop"${insteadText(r.appliedDefault?.instead)}. Stop this work; ask again later if it is still needed.`;
      }
      return `${head}: withdrawn (the card was removed without an answer).`;
    default:
      // Only a default that will really apply the recommended option waits after the deadline (defaultAt is
      // later than expiresAt); one that stops instead is due at the deadline and never says "applies".
      if (ask.onTimeout === "recommended" && typeof ask.expiresAt === "number" && typeof ask.defaultAt === "number" && ask.defaultAt > ask.expiresAt && ask.expiresAt <= Date.now()) {
        const left = Math.max(1, Math.ceil((ask.defaultAt - Date.now()) / 1000));
        return `${head}: the deadline has passed. An answer the owner gave just before it may still arrive; if none does, the server applies the recommended option at defaultAt (in about ${left} s). Call get_answer({ askId: "${ask.id}", waitSeconds: ${Math.min(capS, left + 5)} }) to read which one it was.`;
      }
      if (opts.waitSliceEnded) {
        return `${head}: still pending after the ${capS}s RPC wait slice. The card remains open on SwipeDuck; call get_answer({ askId: "${ask.id}", waitSeconds: ${capS} }) to keep waiting without re-sending.`;
      }
      return opts.timedOut
        ? `${head}: still waiting for the owner (timed out). The card stays on the deck; call get_answer({ askId: "${ask.id}", waitSeconds: ${capS} }) to keep waiting without re-sending, or cancel_ask to withdraw it.`
        : `${head}: waiting for the owner. Call get_answer({ askId: "${ask.id}", waitSeconds: ${capS} }) to read or wait for the answer.`;
  }
}

function toolResult(
  data: Record<string, unknown>,
  text: string,
  isError = false,
  opts: { includeJsonInText?: boolean } = {},
) {
  return {
    content: [{ type: "text", text: opts.includeJsonInText ? `${text}\n\n${JSON.stringify(data, null, 2)}` : text }],
    structuredContent: data,
    isError,
  };
}

const PROJECTABLE_FIELD_SET = new Set<string>(INBOX_PROJECTABLE_FIELDS);

function parseMcpView(v: unknown): InboxViewMode | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !(INBOX_VIEW_MODES as readonly string[]).includes(v)) {
    throw new RpcError(INVALID_PARAMS, `view must be one of ${INBOX_VIEW_MODES.map((x) => `"${x}"`).join(", ")}`);
  }
  return v as InboxViewMode;
}

function parseMcpFields(v: unknown): InboxProjectableField[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length === 0 || v.length > INBOX_FIELDS_MAX) {
    throw new RpcError(INVALID_PARAMS, `fields must be an array of 1..${INBOX_FIELDS_MAX} field names`);
  }
  const out: InboxProjectableField[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    if (typeof item !== "string" || !PROJECTABLE_FIELD_SET.has(item)) {
      throw new RpcError(INVALID_PARAMS, `unknown field in fields: ${describeValue(item)}`);
    }
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item as InboxProjectableField);
    }
  }
  return out;
}

function formatConciseAttachments(raw: unknown): string {
  if (!Array.isArray(raw) || raw.length === 0) return "";
  const items = raw
    .filter((att): att is Record<string, unknown> => isObject(att) && typeof att.id === "string")
    .map((att) => {
      const name = typeof att.name === "string" && att.name ? att.name : String(att.id);
      const url =
        typeof att.url === "string" && att.url.startsWith("/api/inbox/attachments/")
          ? att.url
          : `/api/inbox/attachments/${att.id}`;
      return `${name} (${url})`;
    });
  if (items.length === 0) return "";
  return `${items.length} attachment${items.length === 1 ? "" : "s"}: ${items.join("; ")}`;
}

function conciseProjectedText(ask: Record<string, unknown>, fallbackId: string): string {
  const ref = typeof ask.itemNumber === "number" ? `#${ask.itemNumber}` : `ask ${String(ask.askId ?? ask.id ?? fallbackId)}`;
  const status = typeof ask.status === "string" ? ask.status : "settled";
  const handling = typeof ask.handling === "string" ? ` [${ask.handling}]` : "";
  if (status === "answered" && Array.isArray(ask.answers)) {
    const parts = (ask.answers as Array<{ option?: number | null; label?: string; via?: string; comment?: string; attachments?: unknown }>).map((a) => {
      const attStr = formatConciseAttachments(a.attachments);
      if (a.via === "comment") {
        const body = (typeof a.comment === "string" && a.comment) || (typeof a.label === "string" ? a.label : "");
        return attStr ? `[comment] ${body ? `${body} (${attStr})` : attStr}` : `[comment] ${body}`;
      }
      const base = a.option !== null && a.option !== undefined ? `[${a.option}] ${a.label ?? ""}` : String(a.label ?? "");
      return attStr ? `${base} (${attStr})` : base;
    });
    const note = typeof ask.note === "string" && ask.note ? ` (note: ${ask.note.slice(0, 80)})` : "";
    return `${ref} answered${handling}: ${parts.join(" / ")}${note}`;
  }
  if (status === "clarify" && isObject(ask.clarify)) {
    const files = formatConciseAttachments(ask.clarify.attachments);
    return `${ref} clarify${handling}: ${reasonCodes(ask.clarify)}${files ? " " + files : ""}`;
  }
  if (status === "comment" && isObject(ask.comment)) {
    const text = typeof ask.comment.text === "string" ? ask.comment.text.trim().slice(0, 120) : "";
    const chips = Array.isArray(ask.comment.chips)
      ? ask.comment.chips.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
      : [];
    const attStr = formatConciseAttachments(ask.comment.attachments);
    const body = [text, !text && chips.length > 0 ? chips.join(" / ") : "", attStr].filter(Boolean).join(" — ");
    return `${ref} comment${handling}: ${body || "(empty)"}`;
  }
  if (status === "cancelled") {
    return `${ref} cancelled${ask.reason === "expired" ? " (expired)" : ""}${handling}`;
  }
  if (status === "pending") {
    return `${ref} pending (askId ${fallbackId})`;
  }
  return `${ref} ${status}${handling}`;
}

function listResolutionText(resolution: AskView["resolution"]): string {
  if (!resolution) return "";
  const files = formatConciseAttachments([
    ...(resolution.answers ?? []).flatMap((a) => a.attachments ?? []),
    ...(resolution.comment?.attachments ?? []),
    ...(resolution.clarify?.attachments ?? []),
  ]);
  return ` [${resolution.handling ?? "action_required"}]${files ? `: ${files}` : ""}`;
}

/** Format before field selection so text-only callers retain identity and file references. */
export function conciseListText(asks: readonly AskView[]): string {
  if (!asks.length) return "SwipeDuck asks (0): none";
  const lines = asks.map(({ id, status, resolution }) => `${id} ${status}${listResolutionText(resolution)}`);
  return `SwipeDuck asks (${asks.length}): ${lines.join("\n")}`;
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function describeValue(v: unknown): string {
  if (typeof v === "string") return `string ${JSON.stringify(v.length > 40 ? `${v.slice(0, 40)}…` : v)}`;
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return "array";
  return typeof v;
}

/**
 * Seconds argument: omitted / null -> `def`; a finite number >= 0 is capped at `max`.
 * Strings (even numeric ones like "30"), booleans, non-finite and negative numbers are rejected with a readable error.
 */
function clampSeconds(v: unknown, def: number, max: number, field: string): number {
  if (v === undefined || v === null) return def;
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new RpcError(INVALID_PARAMS, `${field} must be a finite number of seconds (0..${max}), not ${describeValue(v)}`);
  }
  if (v < 0) throw new RpcError(INVALID_PARAMS, `${field} must be >= 0 seconds (got ${v})`);
  return Math.min(v, max);
}

function clampLimit(v: unknown): number {
  if (v === undefined || v === null) return LIST_LIMIT_DEFAULT;
  if (typeof v !== "number" || !Number.isFinite(v) || !Number.isInteger(v)) {
    throw new RpcError(INVALID_PARAMS, `limit must be an integer (1..${LIST_LIMIT_MAX})`);
  }
  return Math.min(Math.max(1, v), LIST_LIMIT_MAX);
}

function optionalIdempotencyKey(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new RpcError(INVALID_PARAMS, "idempotencyKey must be a string");
  const trimmed = v.trim();
  if (!trimmed || trimmed.length > IDEMPOTENCY_KEY_MAX) {
    throw new RpcError(INVALID_PARAMS, `idempotencyKey must be 1..${IDEMPOTENCY_KEY_MAX} chars`);
  }
  if (/[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) {
    throw new RpcError(INVALID_PARAMS, "idempotencyKey must not contain control characters");
  }
  return trimmed;
}

function roundSeconds(ms: number): number {
  return Math.max(0, Math.round((ms / 1000) * 10) / 10);
}

function askIdArg(args: Record<string, unknown>): string {
  const id = args.askId;
  if (typeof id !== "string" || !ASK_ID_RE.test(id)) throw new RpcError(INVALID_PARAMS, "askId must be the 24-character hex id returned by ask_owner");
  return id;
}

/** Fields of ask_owner that are forwarded to POST /api/inbox/asks as is (the server validates them). */
const ASK_FIELDS = ["title", "decide", "stopped", "reassurance", "before", "after", "context", "terms", "question", "options", "recommended", "multi", "questions", "media", "links", "session", "doneMeans", "code", "expiresAt", "idempotencyKey", "onTimeout", "priority"] as const;

interface LexiconView {
  persistent: boolean;
  path: string | null;
  entries: LexiconEntry[];
}

function lexiconEntries(data: Record<string, unknown>): LexiconView {
  const entries = (Array.isArray(data.entries) ? data.entries : []).filter(
    (e): e is LexiconEntry => !!e && typeof e === "object" && typeof (e as LexiconEntry).word === "string",
  );
  return { persistent: data.persistent === true, path: typeof data.path === "string" ? data.path : null, entries };
}

/** The lexicon as LEXICON.md Markdown (same grammar as the file SwipeDuck writes). */
export function lexiconMarkdown(entries: LexiconEntry[]): string {
  return formatLexicon({ preamble: DEFAULT_PREAMBLE, entries });
}

/**
 * The handler's effective per-RPC cap. Values >= RPC_WAIT_CAP_MIN_S go through resolveMaxRpcWaitSeconds
 * (floored, <= 120) so the runtime cap equals the advertised schema maximum. Positive values below
 * RPC_WAIT_CAP_MIN_S are a test-only hook (sub-second waits) and are kept as is; production entry points
 * (stdio env, createApp) always pass a value already clamped to 5..120.
 */
function effectiveCapS(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return MAX_RPC_WAIT_SECONDS;
  return raw >= RPC_WAIT_CAP_MIN_S ? resolveMaxRpcWaitSeconds(raw) : raw;
}

export function createMcpHandler(cfg: McpConfig) {
  const doFetch = cfg.fetch ?? fetch;
  const log = cfg.log ?? (() => {});
  const rpcWaitCapS = effectiveCapS(cfg.maxRpcWaitSeconds);
  /** Cap as advertised to the model (schema maximum and every prose mention); equals rpcWaitCapS in production. */
  const advertisedCapS = rpcWaitCapS >= RPC_WAIT_CAP_MIN_S ? rpcWaitCapS : MAX_RPC_WAIT_SECONDS;
  const tools = buildTools(advertisedCapS);
  const instructions = mcpInstructions(advertisedCapS);
  const pendingHint = pendingWaitHint(advertisedCapS);
  const readable = (ask: AskView, opts: { timedOut?: boolean; waitSliceEnded?: boolean } = {}) => readableFor(ask, { ...opts, capS: advertisedCapS });
  const waitSliceMs = typeof cfg.waitSliceMs === "number" && Number.isFinite(cfg.waitSliceMs) && cfg.waitSliceMs > 0 ? cfg.waitSliceMs : WAIT_SLICE_MS;
  /**
   * In-flight requests by JSON-RPC id. A Set per id: a (buggy) client that reuses an id still in flight gets
   * every matching call aborted by notifications/cancelled, and each call removes only its own controller.
   */
  const inflight = new Map<JsonRpcId, Set<AbortController>>();
  let warnedPlainHttp = false;

  async function httpResponse(method: string, path: string, body: unknown, signal: AbortSignal, acceptConflict = false) {
    const base = parseBaseUrl(cfg.baseUrl);
    const token = cfg.readToken();
    if (!token) {
      throw new ToolError(
        "No SwipeDuck inbox token. Start the server once (`bun run start` in the swipeduck checkout) to mint <data dir>/inbox-token, or set SWIPEDUCK_INBOX_TOKEN / SWIPEDUCK_INBOX_TOKEN_FILE for this MCP server.",
      );
    }
    const u = new URL(base);
    if (!warnedPlainHttp && u.protocol === "http:" && !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) {
      warnedPlainHttp = true;
      log(`[swipeduck-mcp] warning: SWIPEDUCK_URL uses plain http to a non-loopback host; the inbox token travels unencrypted`);
    }
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal,
      });
    } catch (e) {
      if (signal.aborted) throw e;
      const code = (e as { code?: unknown })?.code;
      const message = (e as Error)?.message || String(e);
      const detail = typeof code === "string" && code && !message.includes(code) ? `${code}: ${message}` : message;
      throw new TransientToolError(
        `SwipeDuck is not reachable at ${base} (${detail.slice(0, 160)}). If it is not running, start it with \`bun run start\` in the swipeduck checkout, or set SWIPEDUCK_URL to where it runs. ${TRANSIENT_RETRY_GUIDANCE}`,
      );
    }
    let data: Record<string, unknown> = {};
    try {
      const parsed: unknown = await res.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
    } catch {
      /* non-JSON error page, or the connection dropped mid-body */
      if (signal.aborted) throw signal.reason ?? new Error("aborted");
    }
    const knownConflict = acceptConflict && res.status === 409 && data.code === "already_exists";
    if (!res.ok && !knownConflict) {
      const code = typeof data.code === "string" ? data.code : "error";
      const msg = typeof data.error === "string" ? data.error : res.statusText;
      if (TRANSIENT_HTTP_STATUSES.has(res.status)) {
        throw new TransientToolError(`SwipeDuck is temporarily unavailable (${res.status} ${code}): ${msg}. ${TRANSIENT_RETRY_GUIDANCE}`);
      }
      if (res.status === 422 && code === "question_gate") throw new QuestionGateToolError(msg, data.gate);
      const hint = res.status === 401 ? " Check that SWIPEDUCK_INBOX_TOKEN / the token file matches the server's <data dir>/inbox-token." : "";
      throw new ToolError(`SwipeDuck refused the request (${res.status} ${code}): ${msg}.${hint}`);
    }
    return { status: res.status, data };
  }

  async function http(method: string, path: string, body: unknown, signal: AbortSignal): Promise<Record<string, unknown>> {
    return (await httpResponse(method, path, body, signal)).data;
  }

  /** Resolves after `ms`, or early when `signal` aborts. */
  function pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted || ms <= 0) return resolve();
      const done = () => {
        clearTimeout(t);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const t = setTimeout(done, ms);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  /**
   * Long-polls in WAIT_SLICE_MS slices (default 15 s) until settled, the deadline passes, or the call is aborted.
   * Sends MCP `notifications/progress` after each unsettled slice (with a fixed `total` of planned slices and a
   * readable `message`) so clients using resetTimeoutOnProgress refresh their request timers.
   * A transient outage during a slice (server restart, sleep/wake) is retried until the deadline; the last
   * known pending view is then returned so the caller answers with the usual pending hint.
   */
  async function waitUntil(
    id: string,
    deadline: number,
    signal: AbortSignal,
    progressToken: unknown,
    projection?: { view?: InboxViewMode; fields?: InboxProjectableField[] },
  ): Promise<{ status: string; ask: AskView | Record<string, unknown> }> {
    const startedAt = Date.now();
    const totalS = roundSeconds(deadline - startedAt);
    const totalSlices = Math.max(1, Math.ceil((deadline - startedAt) / waitSliceMs));
    const hasProgressToken = typeof progressToken === "string" || typeof progressToken === "number";
    const projParams = new URLSearchParams();
    if (projection?.view) projParams.set("view", projection.view);
    if (projection?.fields?.length) projParams.set("fields", projection.fields.join(","));
    const projSuffix = projParams.toString();
    let last: { status: string; ask: AskView | Record<string, unknown> } | null = null;
    let lastTransient: TransientToolError | null = null;
    let round = 0;
    while (last === null || last.status === "pending") {
      const remaining = deadline - Date.now();
      if (last !== null && (remaining <= 0 || signal.aborted)) break;
      if (last === null && (remaining <= 0 || signal.aborted) && lastTransient) throw lastTransient;
      const slice = Math.min(remaining, waitSliceMs);
      const sentAt = Date.now();
      try {
        // First read is immediate (an already-settled ask returns at once); later reads long-poll one slice.
        const path =
          last === null
            ? projSuffix
              ? `/api/inbox/asks/${id}/wait?timeoutMs=0&${projSuffix}`
              : `/api/inbox/asks/${id}`
            : `/api/inbox/asks/${id}/wait?timeoutMs=${Math.ceil(slice)}${projSuffix ? `&${projSuffix}` : ""}`;
        const r = await http("GET", path, undefined, signal);
        const wasInitial = last === null;
        const askObj = r.ask as AskView | Record<string, unknown>;
        const status = typeof r.status === "string" ? r.status : String((askObj as { status?: unknown })?.status ?? "pending");
        last = { status, ask: askObj };
        lastTransient = null;
        if (wasInitial) continue;
      } catch (e) {
        if (!(e instanceof TransientToolError) || signal.aborted) throw e;
        lastTransient = e;
        log(`[swipeduck-mcp] wait slice for ${id} hit a transient outage; retrying: ${e.message.slice(0, 120)}`);
        await pause(Math.min(TRANSIENT_RETRY_MS, Math.max(0, deadline - Date.now())), signal);
        continue;
      }
      // A server or proxy that says "pending" at once, instead of holding the request, must not become a tight loop.
      if (last.status === "pending") await pause(Math.min(TRANSIENT_RETRY_MS, slice - (Date.now() - sentAt)), signal);
      round++;
      if (last.status === "pending" && !signal.aborted && deadline - Date.now() > 0 && round < totalSlices && hasProgressToken && cfg.notify) {
        const elapsed = Math.round((Date.now() - startedAt) / 1000);
        cfg.notify({
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: {
            progressToken,
            progress: round,
            total: totalSlices,
            message: `Waiting for owner response on SwipeDuck (${elapsed}s / ${totalS}s)...`,
          },
        });
      }
    }
    return last;
  }

  async function callTool(name: string, args: Record<string, unknown>, signal: AbortSignal, progressToken: unknown) {
    switch (name) {
      case "ask_owner": {
        try { validateAskKeys(args); }
        catch { throw new RpcError(INVALID_PARAMS, "Invalid or unsupported option action"); }
        if (typeof args.title !== "string" || !args.title.trim()) throw new RpcError(INVALID_PARAMS, "title is required");
        const wait = args.wait === undefined ? true : args.wait;
        if (typeof wait !== "boolean") throw new RpcError(INVALID_PARAMS, "wait must be a boolean");
        const cancelOnTimeout = args.cancelOnTimeout ?? false;
        if (typeof cancelOnTimeout !== "boolean") throw new RpcError(INVALID_PARAMS, "cancelOnTimeout must be a boolean");
        const timeoutS = clampSeconds(args.timeoutSeconds, ASK_TIMEOUT_DEFAULT_S, ASK_TIMEOUT_MAX_S, "timeoutSeconds");
        if (cancelOnTimeout && timeoutS === 0) {
          // 0 means "no card expiry"; combined with cancelOnTimeout it would create and immediately withdraw the card.
          throw new RpcError(INVALID_PARAMS, "timeoutSeconds: 0 means no card expiry and cannot be combined with cancelOnTimeout: true (use timeoutSeconds > 0, or cancelOnTimeout: false)");
        }
        const idempotencyKey = optionalIdempotencyKey(args.idempotencyKey);
        const body: Record<string, unknown> = {};
        for (const f of ASK_FIELDS) if (args[f] !== undefined) body[f] = args[f];
        if (idempotencyKey !== undefined) body.idempotencyKey = idempotencyKey;
        const agent = typeof args.agent === "string" && args.agent.trim() ? args.agent : cfg.agentName;
        if (agent) body.agent = agent;
        // Card lifetime uses the full requested timeoutSeconds (default 300 s), even when a single RPC wait is capped lower.
        const onTimeout = args.onTimeout === undefined || args.onTimeout === null ? undefined : args.onTimeout;
        if (onTimeout !== undefined && timeoutS === 0 && args.expiresAt === undefined) {
          throw new RpcError(INVALID_PARAMS, "timeoutSeconds: 0 means no card expiry and cannot be combined with onTimeout (use timeoutSeconds > 0 or expiresAt)");
        }
        // onTimeout needs a deadline: it sets one from timeoutSeconds (default 300 s) even with wait: false.
        if ((wait || args.timeoutSeconds !== undefined || onTimeout !== undefined) && (timeoutS >= AUTO_EXPIRY_MIN_S || (cancelOnTimeout && timeoutS > rpcWaitCapS) || (onTimeout !== undefined && timeoutS > 0)) && body.expiresAt === undefined) {
          body.expiresAt = Date.now() + Math.round(timeoutS * 1000);
        }
        if (cancelOnTimeout) body.cancelOnTimeout = true;
        let created: Record<string, unknown>;
        try {
          created = await http("POST", "/api/inbox/asks", body, signal);
        } catch (e) {
          if (!(e instanceof QuestionGateToolError)) throw e;
          // Nothing reached the owner: give the agent the reasons and the fix as data, flagged as an error.
          return toolResult({ status: "sent_back", created: false, ...(e.gate && typeof e.gate === "object" ? { gate: e.gate } : {}) }, e.message, true);
        }
        const warnings = Array.isArray(created.warnings) ? created.warnings : [];
        const deduplicated = created.deduplicated === true;
        let ask = created.ask as AskView;
        const baseExtra = { ...(deduplicated ? { deduplicated: true } : {}), ...(warnings.length ? { warnings } : {}) };
        // Already settled (e.g. deduplicated via idempotencyKey): return immediately without waiting.
        if (ask.status !== "pending") {
          return toolResult(structuredFor(ask, baseExtra), readable(ask));
        }
        if (!wait) {
          const data = structuredFor(ask, { waiting: false, ...baseExtra });
          return toolResult(data, readable(ask));
        }
        const rpcWaitS = Math.min(timeoutS, rpcWaitCapS);
        const waitStart = Date.now();
        ask = (await waitUntil(ask.id, waitStart + rpcWaitS * 1000, signal, progressToken)).ask as AskView;
        const waitedSeconds = roundSeconds(Date.now() - waitStart);
        if (ask.status === "pending") {
          // Separate card lifetime from the single-RPC wait slice: never cancel while card expiresAt is still in the future.
          const sliceEndedBeforeExpiry =
            timeoutS > rpcWaitCapS || (typeof ask.expiresAt === "number" && ask.expiresAt > Date.now() + 1000);
          if (sliceEndedBeforeExpiry) {
            const data = structuredFor(ask, { waitedSeconds, hint: pendingHint, ...baseExtra });
            return toolResult(data, readable(ask, { waitSliceEnded: true }));
          }
          if (cancelOnTimeout && (!deduplicated || ask.cancelOnExpiry === true)) {
            // Same record as the server's "cancel" default (reason expired), also for a card under 5 s that
            // has no server deadline.
            ask = (await http("DELETE", `/api/inbox/asks/${ask.id}?reason=expired`, undefined, signal)).ask as AskView;
          } else if (ask.onTimeout && typeof ask.expiresAt === "number" && !signal.aborted) {
            // The default is due within a second ("recommended" waits INBOX_TIMEOUT_GRACE_MS after the deadline
            // for a last-moment answer, and the result then says how long to keep waiting).
            const due = (typeof ask.defaultAt === "number" ? ask.defaultAt : ask.expiresAt) - Date.now();
            if (due > 0) await new Promise((r) => setTimeout(r, Math.min(due + 50, 1_500)));
            if (!signal.aborted) ask = (await http("GET", `/api/inbox/asks/${ask.id}`, undefined, signal)).ask as AskView;
          }
          const data = structuredFor(ask, {
            timedOut: true,
            waitedSeconds,
            ...(ask.status === "pending" ? { hint: pendingHint } : {}),
            ...baseExtra,
          });
          return toolResult(data, readable(ask, { timedOut: true }));
        }
        return toolResult(structuredFor(ask, baseExtra), readable(ask));
      }
      case "get_answer": {
        const id = askIdArg(args);
        const waitS = clampSeconds(args.waitSeconds, 0, rpcWaitCapS, "waitSeconds");
        const view = parseMcpView(args.view);
        const fields = parseMcpFields(args.fields);
        const compactMode = view === "minimal" || (fields !== undefined && fields.length > 0);
        const projParams = new URLSearchParams();
        if (view) projParams.set("view", view);
        if (fields?.length) projParams.set("fields", fields.join(","));
        const projQuery = projParams.toString();

        if (compactMode) {
          let projected: Record<string, unknown>;
          let status: string;
          let waitedSeconds: number | undefined;
          if (waitS <= 0) {
            const r = await http("GET", `/api/inbox/asks/${id}${projQuery ? `?${projQuery}` : ""}`, undefined, signal);
            projected = (isObject(r.ask) ? r.ask : {}) as Record<string, unknown>;
            status =
              typeof r.status === "string"
                ? r.status
                : typeof projected.status === "string"
                  ? projected.status
                  : "pending";
          } else {
            const waitStart = Date.now();
            const waited = await waitUntil(id, waitStart + waitS * 1000, signal, progressToken, { view, fields });
            waitedSeconds = roundSeconds(Date.now() - waitStart);
            projected = (isObject(waited.ask) ? waited.ask : {}) as Record<string, unknown>;
            status = waited.status;
          }
          let data: Record<string, unknown>;
          if (fields?.length) {
            data = { ...projected };
            if (status === "pending" && waitedSeconds !== undefined) data.waitedSeconds = waitedSeconds;
          } else {
            const { id: rawId, ...rest } = projected;
            data = {
              askId: typeof rawId === "string" ? rawId : id,
              ...rest,
              ...(status === "pending" && waitedSeconds !== undefined ? { waitedSeconds } : {}),
            };
          }
          return toolResult(data, conciseProjectedText({ ...data, status }, id));
        }

        const isStandard = view === "standard";
        const includeJsonInText = view === "full";
        if (waitS <= 0) {
          const ask = (await http("GET", `/api/inbox/asks/${id}${projQuery ? `?${projQuery}` : ""}`, undefined, signal)).ask as AskView;
          const extra = ask.status === "pending" ? { hint: pendingHint } : {};
          return toolResult(structuredFor(ask, extra, { omitSummary: isStandard }), readable(ask), false, { includeJsonInText });
        }
        const waitStart = Date.now();
        const ask = (await waitUntil(id, waitStart + waitS * 1000, signal, progressToken, view ? { view } : undefined)).ask as AskView;
        const waitedSeconds = roundSeconds(Date.now() - waitStart);
        if (ask.status === "pending") {
          return toolResult(
            structuredFor(ask, { waitedSeconds, hint: pendingHint }, { omitSummary: isStandard }),
            readable(ask, { timedOut: true }),
            false,
            { includeJsonInText },
          );
        }
        return toolResult(structuredFor(ask, {}, { omitSummary: isStandard }), readable(ask), false, { includeJsonInText });
      }
      case "list_asks": {
        const status = args.status ?? "all";
        if (status !== "pending" && status !== "answered" && status !== "cancelled" && status !== "all") {
          throw new RpcError(INVALID_PARAMS, 'status must be "pending", "answered", "cancelled", or "all"');
        }
        if (args.session !== undefined && args.session !== null && typeof args.session !== "string") {
          throw new RpcError(INVALID_PARAMS, "session must be a string");
        }
        if (args.agent !== undefined && args.agent !== null && typeof args.agent !== "string") {
          throw new RpcError(INVALID_PARAMS, "agent must be a string");
        }
        const session = typeof args.session === "string" && args.session.trim() ? args.session.trim() : undefined;
        const agent = typeof args.agent === "string" && args.agent.trim() ? args.agent.trim() : undefined;
        const limit = clampLimit(args.limit);
        const view = parseMcpView(args.view);
        const fields = parseMcpFields(args.fields);
        const compactMode = view === "minimal" || (fields !== undefined && fields.length > 0);
        const params = new URLSearchParams({ status, order: "newest", limit: String(limit) });
        if (session) params.set("session", session);
        if (agent) params.set("agent", agent);
        if (view) params.set("view", view);
        if (fields?.length) params.set("fields", fields.join(","));
        // Keep fields on the HTTP request: metadata-only polls must not mark resolutions read.
        if (compactMode) params.set("includeListText", "1");
        const res = await http("GET", `/api/inbox/asks?${params.toString()}`, undefined, signal);
        const rows = Array.isArray(res.asks) ? res.asks : [];
        if (compactMode) {
          const items = fields?.length ? rows : rows.map(({ id, ...rest }) => ({ askId: id, ...rest }));
          // Older HTTP servers may omit the optional pre-projection text.
          const text = typeof res.listText === "string" ? res.listText : `SwipeDuck asks (${items.length}): ${JSON.stringify(items)}`;
          return toolResult({ count: items.length, asks: items }, text);
        }
        const rawAsks = rows as AskView[];
        if (view === "standard") {
          const items = rawAsks.map((a) => {
            const { summary, status, ...details } = a.resolution ?? {};
            return {
              askId: a.id,
              itemNumber: a.itemNumber,
              title: a.title,
              status: a.status,
              agent: a.agent,
              createdAt: a.createdAt,
              ...details,
              ...(a.resolution ? { handling: a.resolution.handling ?? "action_required", answerSummary: answerSummaryFor(a) } : {}),
            };
          });
          return toolResult({ count: items.length, asks: items }, conciseListText(rawAsks));
        }
        const items = rawAsks.map((a) => {
          // Full rows already carry attachments under resolution. Default rows need their own file list.
          const attachments = view === "full" ? [] : listAttachments(a);
          return {
            askId: a.id,
            cardId: a.cardId,
            itemNumber: a.itemNumber,
            title: a.title,
            status: a.status,
            createdAt: a.createdAt ?? null,
            answeredAt: a.resolution?.answeredAt ?? null,
            expiresAt: a.expiresAt ?? null,
            session: a.session ?? null,
            agent: a.agent,
            ...(a.priority ? { priority: a.priority } : {}),
            ...(a.idempotencyKey ? { idempotencyKey: a.idempotencyKey } : {}),
            ...(a.resolution?.handling ? { handling: a.resolution.handling } : {}),
            ...(a.resolution?.actionOutcome ? { actionOutcome: a.resolution.actionOutcome } : {}),
            ...(a.resolution?.wakeTriggered !== undefined ? { wakeTriggered: a.resolution.wakeTriggered } : {}),
            ...(a.resolution?.onSelect ? { onSelect: a.resolution.onSelect } : {}),
            ...(a.resolution && a.resolution.readBackAt !== undefined ? { readBackAt: a.resolution.readBackAt } : {}),
            ...(attachments.length ? { attachments } : {}),
            answerSummary: answerSummaryFor(a, attachments),
          };
        });
        const filters = { status, ...(session ? { session } : {}), ...(agent ? { agent } : {}), limit };
        if (view === "full") {
          const asks = rawAsks.map((ask, i) => ({ ...items[i], ...ask }));
          return toolResult({ count: asks.length, filters, asks }, conciseListText(rawAsks), false, { includeJsonInText: true });
        }
        const lines = [`SwipeDuck asks (${items.length} item(s), newest first; status=${status}${session ? `, session~="${session}"` : ""}${agent ? `, agent~="${agent}"` : ""}).`];
        for (const [i, it] of items.entries()) {
          const meta = [it.status, it.agent, it.session ? `session:${it.session}` : ""].filter(Boolean).join(" · ");
          lines.push(`- #${it.itemNumber} [${meta}] "${it.title}" (askId ${it.askId})${listResolutionText(rawAsks[i]!.resolution)}${it.answerSummary ? ` — ${it.answerSummary}` : ""}`);
        }
        if (!items.length) lines.push("(no matching asks)");
        else lines.push(`Call get_answer({ askId, waitSeconds: ${advertisedCapS} }) to wait for or inspect any ask in full.`);
        return toolResult({ count: items.length, filters, asks: items }, lines.join("\n"));
      }
      case "react_chat": {
        const agent = args.agent === undefined ? cfg.agentName : args.agent;
        if (Object.keys(args).some(k => !["agent", "channel", "messageId", "emoji", "action"].includes(k)) ||
            (agent !== undefined && !isValidBotName(agent)) || !isValidReactionEmoji(args.emoji) ||
            (args.action !== undefined && args.action !== "add" && args.action !== "remove") ||
            [args.channel, args.messageId].some(v => v !== undefined && (typeof v !== "string" || !REQUEST_ID_RE.test(v)))) {
          throw new RpcError(INVALID_PARAMS, "Expected a single emoji, a valid target and add or remove");
        }
        const result = await http("POST", "/api/inbox/chat", {
          action: "react", resolveTarget: true, agent, channel: args.channel, messageId: args.messageId,
          emoji: args.emoji, remove: args.action === "remove",
        }, signal);
        return toolResult(result, args.action === "remove" ? "Reaction removed." : "Reaction added.");
      }
      case "cancel_ask": {
        const id = askIdArg(args);
        const ask = (await http("DELETE", `/api/inbox/asks/${id}`, undefined, signal)).ask as AskView;
        return toolResult(structuredFor(ask), readable(ask));
      }
      case "get_lexicon": {
        const section = args.section ?? "all";
        if (section !== "all" && section !== "unknown" && section !== "known") throw new RpcError(INVALID_PARAMS, 'section must be "all", "unknown" or "known"');
        const lex = lexiconEntries(await http("GET", "/api/inbox/lexicon", undefined, signal));
        const picked = lex.entries.filter((e) => section === "all" || (section === "known" ? e.known : !e.known));
        const unknown = picked.filter((e) => !e.known);
        const known = picked.filter((e) => e.known);
        const fmt = (e: LexiconEntry) => `- ${e.word}${e.note ? ` — ${e.note}` : " — (no explanation yet)"}`;
        const lines = [`SwipeDuck owner lexicon (${picked.length} word(s)${lex.path ? `, ${lex.path}` : ""}).`];
        if (section !== "known") lines.push("", "Unknown to the owner (explain or replace these):", ...(unknown.length ? unknown.map(fmt) : ["(none)"]));
        if (section !== "unknown") lines.push("", "Already known (no gloss needed):", ...(known.length ? known.map(fmt) : ["(none)"]));
        const data = { section, persistent: lex.persistent, path: lex.path, unknown: unknown.map((e) => e.word), known: known.map((e) => e.word), entries: picked };
        return toolResult(data, lines.join("\n"));
      }
      case "fill_lexicon_note": {
        if (typeof args.word !== "string") throw new RpcError(INVALID_PARAMS, "word must be a string");
        if (typeof args.note !== "string") throw new RpcError(INVALID_PARAMS, "note must be a string");
        const word = cleanWord(args.word);
        if (!word) throw new RpcError(INVALID_PARAMS, "word must be a non-empty string");
        const note = cleanNote(args.note);
        if (!note || isPendingNote(note)) throw new RpcError(INVALID_PARAMS, "note must be a non-empty plain explanation (not a pending placeholder)");
        const res = await http("PATCH", "/api/inbox/lexicon", { word, note }, signal);
        const updated = Array.isArray(res.updated) ? res.updated.filter((x): x is string => typeof x === "string") : [];
        const skipped = Array.isArray(res.skipped) ? res.skipped.filter((x): x is string => typeof x === "string") : [];
        const resolvedWord = updated[0] ?? skipped[0] ?? word;
        const text =
          updated.length > 0
            ? `Updated pending lexicon note for "${resolvedWord}".`
            : `Skipped "${resolvedWord}": not in the owner's lexicon or already has an explanation (existing notes are never overwritten).`;
        return toolResult({ ok: true, word: resolvedWord, updated, skipped }, text);
      }
      case "add_lexicon_word": {
        if (Object.keys(args).some((key) => !["word", "note", "source"].includes(key))) {
          throw new RpcError(INVALID_PARAMS, "arguments may contain only word, note, and optional source");
        }
        let input: ReturnType<typeof validateAddWordInput>;
        try {
          input = validateAddWordInput({ word: args.word, note: args.note, source: args.source });
        } catch (error) {
          if (error instanceof LexiconError) throw new RpcError(INVALID_PARAMS, error.message);
          throw error;
        }
        const { word, note } = input;
        const source = input.source ?? defaultMcpLexiconSource(cfg.agentName);
        const response = await httpResponse("POST", "/api/inbox/lexicon", { word, note, source }, signal, true);
        const { status, entry, hint, persistent } = response.data;
        if (response.status === 201 && status === "added" && entry) {
          const lexicon = persistent === false ? "the in-memory (non-persistent) lexicon" : "the owner's lexicon";
          return toolResult(
            { ok: true, added: true, status, entry, ...(typeof persistent === "boolean" ? { persistent } : {}) },
            `Added "${word}" to ${lexicon} as an unknown word.`,
          );
        }
        if (response.status === 409 && entry) {
          const skipped = `Skipped "${word}": `;
          if (status === "already_exists_pending") {
            return toolResult(
              { ok: true, added: false, status, entry, ...(typeof hint === "string" ? { hint } : {}) },
              skipped + "it already exists with a pending explanation. Use fill_lexicon_note to fill it.",
            );
          }
          if (status === "already_exists_with_note") {
            return toolResult({ ok: true, added: false, status, entry }, skipped + "it already has an explanation.");
          }
          if (status === "already_exists_known") {
            return toolResult({ ok: true, added: false, status, entry }, skipped + "the owner has marked it as known.");
          }
        }
        throw new ToolError("SwipeDuck returned an unexpected response to the lexicon addition.");
      }
      default:
        throw new RpcError(INVALID_PARAMS, `unknown tool: ${name}`);
    }
  }

  async function dispatch(req: JsonRpcRequest, signal: AbortSignal): Promise<unknown> {
    const params = req.params;
    switch (req.method) {
      case "initialize": {
        const requested = isObject(params) && typeof params.protocolVersion === "string" ? params.protocolVersion.trim() : "";
        const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0];
        return {
          protocolVersion,
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: MCP_SERVER_NAME, version: cfg.version },
          instructions,
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return { tools };
      case "resources/list":
        return { resources: RESOURCES };
      case "resources/templates/list":
        return { resourceTemplates: [] };
      case "resources/read": {
        if (!isObject(params) || typeof params.uri !== "string") throw new RpcError(INVALID_PARAMS, "resources/read needs { uri }");
        if (params.uri !== LEXICON_URI && params.uri !== "swipedeck://lexicon") throw new RpcError(RESOURCE_NOT_FOUND, `resource not found: ${params.uri.slice(0, 200)}`);
        let text: string;
        try {
          text = lexiconMarkdown(lexiconEntries(await http("GET", "/api/inbox/lexicon", undefined, signal)).entries);
        } catch (e) {
          if (e instanceof ToolError) throw new RpcError(INTERNAL_ERROR, e.message);
          throw e;
        }
        return { contents: [{ uri: params.uri, mimeType: "text/markdown", text }] };
      }
      case "tools/call": {
        if (!isObject(params) || typeof params.name !== "string") throw new RpcError(INVALID_PARAMS, "tools/call needs { name, arguments }");
        const args = params.arguments === undefined ? {} : params.arguments;
        if (!isObject(args)) throw new RpcError(INVALID_PARAMS, "arguments must be an object");
        const meta = isObject(params._meta) ? params._meta : {};
        try {
          return await callTool(params.name, args, signal, meta.progressToken);
        } catch (e) {
          if (e instanceof TransientToolError) return toolResult({ error: e.message, retryable: true }, e.message, true);
          if (e instanceof ToolError) return toolResult({ error: e.message }, e.message, true);
          throw e;
        }
      }
      default:
        throw new RpcError(METHOD_NOT_FOUND, `method not found: ${req.method}`);
    }
  }

  /**
   * Handles one parsed message. Returns the response, or null for notifications / cancelled requests.
   * `outer` (the HTTP request's signal on /mcp) aborts the call when the client disconnects.
   */
  async function handle(msg: unknown, outer?: AbortSignal): Promise<JsonRpcResponse | null> {
    if (!isObject(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      // A response from the client (we send no requests) or garbage.
      if (isObject(msg) && msg.jsonrpc === "2.0" && msg.method === undefined && ("result" in msg || "error" in msg)) return null;
      const id = isObject(msg) && (typeof msg.id === "string" || typeof msg.id === "number") ? msg.id : null;
      return { jsonrpc: "2.0", id, error: { code: INVALID_REQUEST, message: "invalid JSON-RPC 2.0 request" } };
    }
    const req = msg as unknown as JsonRpcRequest;
    const isNotification = req.id === undefined;
    if (isNotification) {
      if (req.method === "notifications/cancelled" && isObject(req.params)) {
        const rid = req.params.requestId;
        if (typeof rid === "string" || typeof rid === "number") {
          for (const c of inflight.get(rid) ?? []) c.abort();
        }
      }
      // notifications/initialized and any other notification: nothing to answer.
      return null;
    }
    const id = req.id as JsonRpcId;
    if (typeof id !== "string" && typeof id !== "number") return { jsonrpc: "2.0", id: null, error: { code: INVALID_REQUEST, message: "id must be a string or number" } };
    const ctl = new AbortController();
    let mine = inflight.get(id);
    if (!mine) {
      mine = new Set();
      inflight.set(id, mine);
    }
    mine.add(ctl);
    const onOuter = () => ctl.abort();
    if (outer?.aborted) ctl.abort();
    else outer?.addEventListener("abort", onOuter, { once: true });
    try {
      const result = await dispatch(req, ctl.signal);
      if (ctl.signal.aborted) return null;
      return { jsonrpc: "2.0", id, result };
    } catch (e) {
      // A cancelled request gets no response (MCP cancellation rules).
      if (ctl.signal.aborted) return null;
      if (e instanceof RpcError) return { jsonrpc: "2.0", id, error: { code: e.code, message: e.message } };
      log(`[swipeduck-mcp] internal error in ${req.method}: ${(e as Error).message}`);
      return { jsonrpc: "2.0", id, error: { code: INTERNAL_ERROR, message: "internal error" } };
    } finally {
      outer?.removeEventListener("abort", onOuter);
      const set = inflight.get(id);
      if (set) {
        set.delete(ctl);
        if (set.size === 0) inflight.delete(id);
      }
    }
  }

  /** Parses one line of the stdio stream. Returns zero or more responses (a batch array gives several). */
  async function handleLine(line: string): Promise<Array<JsonRpcResponse | JsonRpcResponse[]>> {
    const trimmed = line.trim();
    if (!trimmed) return [];
    let msg: unknown;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return [{ jsonrpc: "2.0", id: null, error: { code: PARSE_ERROR, message: "parse error: invalid JSON" } }];
    }
    if (Array.isArray(msg)) {
      if (msg.length === 0) return [{ jsonrpc: "2.0", id: null, error: { code: INVALID_REQUEST, message: "empty batch" } }];
      const out = (await Promise.all(msg.map((m) => handle(m)))).filter((r): r is JsonRpcResponse => r !== null);
      return out.length ? [out] : [];
    }
    const r = await handle(msg);
    return r ? [r] : [];
  }

  function abortAll(): void {
    for (const set of inflight.values()) for (const c of set) c.abort();
  }

  return {
    handle,
    handleLine,
    abortAll,
    /** Number of in-flight requests (counting every controller, including ones sharing a reused id). */
    get inflightCount() {
      let n = 0;
      for (const set of inflight.values()) n += set.size;
      return n;
    },
    /** Number of distinct JSON-RPC ids currently tracked (tests prove empty sets are removed). */
    get inflightIdCount() {
      return inflight.size;
    },
    /** The cap this handler enforces per RPC (seconds) and advertises to the model. */
    rpcWaitCapS,
    advertisedCapS,
  };
}
