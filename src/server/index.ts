// SwipeDuck Bun HTTP server: static PWA + JSON API.
//   SWIPEDUCK_HOST (default 127.0.0.1), SWIPEDUCK_PORT (default 4177)
//   SWIPEDUCK_ALLOWED_HOSTS  extra allowed hostnames (comma separated)
//   SWIPEDUCK_PUBLIC_URL     canonical public http(s)://host[:port] origin for Smart Live QR (auto-trusted in allowedHosts)
//   SWIPEDUCK_MEDIA_ROOTS    media roots (path-delimiter separated)
//   SWIPEDUCK_ORCA_BIN       Orca CLI path
//   SWIPEDUCK_ORCA_FROM      sender handle passed as --from to `orca orchestration send` (default swipeduck)
//   SWIPEDUCK_LIVE=0         hard-disable LIVE mode (queue + dispatch)
//   SWIPEDUCK_DEMO=1         optional offline preview: serve the built-in sample deck and an
//                            in-memory lexicon instead of calling the Orca CLI (off by default).
//                            The UI still boots as LIVE; nothing is ever sent to a bot.
//   SWIPEDUCK_ORCA_BOTS_DIR / SWIPEDUCK_ORCA_ASSETS_DIR  bot.json files / Orca mascot SVGs (read only)
//   SWIPEDUCK_PROVIDERS      auto (default) | all | orca | inbox — which card sources are active.
//                            auto: the HTTP inbox always; Orca when its CLI is installed (or a runner is injected).
//   SWIPEDUCK_DATA_DIR       SwipeDuck state directory (new ~/.swipeduck, existing ~/.swipedeck retained)
//   SWIPEDUCK_INBOX_STORE    inbox JSON store (default <data dir>/inbox.json, 0600, atomic writes)
//   SWIPEDUCK_INBOX_TOKEN / SWIPEDUCK_INBOX_TOKEN_FILE  Bearer token for /api/inbox/* and /mcp (default
//                            file <data dir>/inbox-token, minted on first start; never logged or served).
//                            An env token must be 32+ chars without whitespace / control characters.
//   SWIPEDUCK_LEXICON_PATH   lexicon file (default: an existing ~/.agents/owner-lexicon/LEXICON.md, else
//                            <data dir>/lexicon.md)
//   SWIPEDUCK_CONFIG_ENV     settings file read at startup (default <data dir>/config.env; SWIPEDUCK_* keys)
//
// Routes beyond the deck: GET /api/events (live SSE stream), GET /api/history (recent answers),
// POST /api/test-card (one safe sample card), GET/POST/PATCH /api/inbox/lexicon and /mcp (Streamable HTTP MCP).
//
// The app always starts in LIVE: `?mode=` may be omitted on every route. Without
// SWIPEDUCK_DEMO=1 an explicit `mode: "sandbox"` is refused, so no sample card can mix
// into a real queue by accident.

import { envValue } from "./brand-env";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { ASSET_VERSION } from "../client/build-meta";
import { homedir } from "node:os";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { contentDispositionAttachment, downloadLengthHeader, isDownloadRequested } from "../shared/media-download";
import type { BotStatus, CodexReceipt, DispatchResult, HistoryRecord, MediaAsset, SummaryResponse, ClarifyPayload, CommentPayload, ConnectQrReachability, ConnectQrResponse, DecisionPayload, HistoryResponse, LexiconOpPayload, LexiconResponse, QueueResponse, RunMode, SummaryActiveWork } from "../shared/types";
import { CLARIFY_KNOWN_IDS } from "../shared/clarify-reasons";
import { ClarifyCaptureStore, isCaptureStatus, loadClarifyCaptureConfig, validRecordPath } from "./clarify-capture";
import { LexiconSyncScheduler, loadLexiconSyncConfig } from "./wiki-sync";
import { annotateTerms, cleanNote, cleanWord } from "../shared/clarify";
import { renderQrSvg } from "../shared/qr";
import { AVATAR_COPIES_DIRNAME, BotAvatars, normalizeAvatarTheme, serveBotAvatar } from "./bot-avatars";
import { ensureDataDir } from "./data-dir";
import { startupConfig } from "./config-env";
import { DemoShareManager, type DemoShareManagerOptions } from "./demo-share";
import { isPushEndpoint } from "./notify/web-push/endpoint-policy";
import { PUSH_PLATFORMS, PushStoreError, parseKinds, parsePushKeys, type PushPlatform } from "./notify/web-push/store";
import { PushDeviceLimitError, WebPushDisabledError, WebPushService, type WebPushOptions } from "./notify/web-push/service";
import { EventHub } from "./events";
import { HistoryStore, parseHistoryLimit } from "./history";
import { HISTORY_ORCA_TIMEOUT_MS, HistoryDetailResolver, isValidHistoryId, stripHistorySnapshot } from "./history-detail";
import { HISTORY_MEDIA_DIR_NAME, HISTORY_MEDIA_URL_PREFIX, HistoryMediaStore, serveHistoryMedia, type HistoryMediaSource } from "./history-media";
import { formatDisplayPath, isPendingNote, Lexicon, LexiconError, resolveLexiconPath, validateAddWordInput } from "./lexicon";
import { GenericInbox, INBOX_LIST_STATUSES, normalizeAgentKey, parseInboxListLimit, parseWaitTimeout, type InboxAskView, type InboxListStatus, type NormalizedAsk } from "./inbox";
import { parseInboxFields, parseInboxView, projectInboxAsk } from "./inbox-projection";
import { METRICS_WINDOWS, MetricsStore, type MetricsWindow } from "./metrics";
import { conciseListText } from "../mcp/protocol";
import { handleMcpHttp, isMcpPath } from "./mcp-http";
import { androidRelease, isHttps } from "./android-release";
import { acceptsGzip, gzip, gzipJson, StaticFiles } from "./compress";
import { bunRunner, ORCA_TIMEOUT_MS, DispatchError, mapBounded, QUEUE_CONCURRENCY, OrcaAdapter, resolveOrcaBin, type AdapterOptions, type Runner } from "./orca-adapter";
import { inboxGateInput, QuestionGate, QuestionGateError } from "./question-gate";
import { inboxHistoryRecord, InboxProvider } from "./providers/inbox-provider";
import { ORCA_CARD_PREFIX, OrcaProvider } from "./providers/orca-provider";
import { ProviderRegistry } from "./providers/registry";
import { SandboxProvider } from "./providers/sandbox-provider";
import { SANDBOX_BOTS } from "./sandbox-deck";
import { serveSandboxMedia } from "./sandbox-media";
import { buildDemoSummary, buildSummary, buildSummaryChat, isCardUrgent, notifyPlainText, SUMMARY_CHAT_CHANNELS_MAX, type SummaryChatCandidate } from "./summary";
import { NotificationHub, type ChatSource, type NotifySink } from "./notify/hub";
import { NotifySettingsStore } from "./notify/settings";
import {
  authenticateInboxRequest,
  BodyTooLargeError,
  buildAllowedHosts,
  buildMediaPolicy,
  checkInboxTokenValue,
  checkMediaPath,
  checkStatePath,
  classifyConnectReachability,
  CSRF_HEADER,
  guardBrowserAdminRequest,
  guardRequest,
  hostnameFromHostHeader,
  isAllowedHost,
  isAllowedOrigin,
  isLoopbackHost,
  MediaRegistry,
  mintToken,
  normalizeAllowedHosts,
  PAGE_CSP,
  parseCookie,
  parsePublicUrl,
  parseRange,
  readBoundedBytes,
  resolveInboxToken,
  resolveDataDir,
  SECURITY_HEADERS,
  TOKEN_DEPRECATED_HEADER,
  type InboxGuardResult,
  type InboxPrincipal,
  SESSION_COOKIE_NAME,
  tokensEqual,
  type MediaPolicy,
} from "./security";

import { arrivedAt, EMPTY_CHAT_UNREAD, isReplyUnread } from "../shared/chat-unread";
import type { AgentTokenScope } from "../shared/agent-tokens";
import { inboxRouteAccess } from "./inbox-access";
import { REQUEST_ID_RE } from "../shared/types";
import { isValidBotName } from "../shared/bot-name";
import { latestActivityAt, type InboxHealthResponse } from "../shared/agent-liveness";
import { defaultQuickReplies, QUICK_REPLIES_MAX_BYTES } from "../shared/quick-replies";
import { isExternalBot, normalizeAgentKey as normalizeRailAgentKey } from "../shared/rail-prefs";
import { clipNotifyText, isAgentMuted, isNotifyTargetId, NOTIFY_SETTINGS_MAX_BYTES, NOTIFY_TITLE_MAX } from "../shared/notify";
import { AgentActivityTracker } from "./agent-activity";
import { AgentTokenError, AgentTokenStore, type RotateAgentTokenInput } from "./agent-tokens";
import { AgentChat } from "./agent-chat";
import { InboxChats, OrcaChats, demoReactionRows } from "./agent-channels";
import { BotReplyAttachmentRegistry } from "./bot-reply-attachments";
import {
  CHAT_ATTACH_DIR_NAME,
  ChatAttachmentStore,
  handleAttachmentUpload,
  serveChatAttachment,
  serveChatAttachmentPdfInfo,
  serveChatAttachmentPdfPage,
  type AttachmentResolver,
} from "./chat-attachments";
import { ChatLog } from "./chat-log";
import { repairReplyTimes } from "./chat-reply-repair";
import { type AnswerWatchOptions, ChatReadStore, ChatUnreadService, WatchLookStore } from "./chat-unread";
import { PdfRenderer } from "./pdf-render";
import { QuickRepliesStore } from "./quick-replies";
import { enrichRailBots, RAIL_AVATAR_ID_RE, RAIL_AVATAR_MAX_BYTES, RAIL_PREFS_MAX_BYTES, RailPrefsStore } from "./rail-prefs";

export const VERSION = "0.1.0";
/** JSON request bodies are tiny; 64 KiB leaves room for a long comment in UTF-8. */
export const MAX_BODY_BYTES = 64 * 1024;
/**
 * The Android app asks for the summary at once when a poll announced a change, and with the very same
 * request when the owner refreshes its widget by hand. Only a request this soon after the announcement
 * shares that poll's read; at any other time the summary asks Orca.
 */
const SUMMARY_REUSE_MS = 2_000;
const TOKEN_PLACEHOLDER = "__SWIPEDECK_TOKEN__";

/** One-line, length-capped log value: control characters (\r \n \t …) are stripped. */
export function sanitizeLogValue(value: unknown, max = 80): string {
  return String(value ?? "").replace(/[\u0000-\u001F\u007F]/g, "").slice(0, max);
}

/** Path only (no query string, no headers) so logs never carry tokens or user input. */
export function safePathname(url: string): string {
  try {
    return new URL(url).pathname.slice(0, 200);
  } catch {
    return "(bad url)";
  }
}

/** `/api/inbox` and everything below it (exact segment match: `/api/inboxes` is not an inbox route). */
function isInboxPath(path: string): boolean {
  return path === "/api/inbox" || path.startsWith("/api/inbox/");
}

/** Browser-only admin endpoints guarded by `guardBrowserAdminRequest` on every method including GET. */
function isBrowserAdminPath(path: string): boolean {
  return path === "/api/notify/settings" || path === "/api/agent-tokens" || path.startsWith("/api/agent-tokens/");
}

export const CONNECT_QR_NOTE = "URL only — never contains tokens or credentials";

export interface ResolvedConnectQrTarget {
  url: string;
  reachability: ConnectQrReachability;
  requiresTailscale: boolean;
  fallbackUsed: boolean;
}

/**
 * Resolves the canonical origin (`scheme://host[:port]`) for `GET /api/connect-qr`.
 * Strips path, query, hash, and rejects non-http(s), userinfo, or hosts outside `allowed` with 400 `bad_url`.
 */
export function resolveConnectOrigin(rawUrl: string | null, req: Request, allowed: Set<string>): string {
  if (rawUrl !== null) {
    const trimmed = rawUrl.trim();
    if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) {
      throw new DispatchError("bad_url", "url must be a valid http(s) URL on an allowed host", 400);
    }
    if (/^https?:\/\/[^/?#]*@/i.test(trimmed)) {
      throw new DispatchError("bad_url", "url must not contain credentials or userinfo", 400);
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new DispatchError("bad_url", "url must be a valid http(s) URL", 400);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new DispatchError("bad_url", "url must use http: or https:", 400);
    }
    if (parsed.username || parsed.password) {
      throw new DispatchError("bad_url", "url must not contain credentials or userinfo", 400);
    }
    if (!isAllowedHost(parsed.host, allowed)) {
      throw new DispatchError("bad_url", "url host is not allowed", 400);
    }
    return parsed.origin;
  }

  const reqUrl = new URL(req.url);
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const scheme = forwardedProto === "https" || forwardedProto === "http" ? forwardedProto : reqUrl.protocol === "https:" ? "https" : "http";
  const host = req.headers.get("host")?.trim() || reqUrl.host;
  if (!isAllowedHost(host, allowed)) {
    throw new DispatchError("bad_url", "host is not allowed", 400);
  }
  try {
    return new URL(`${scheme}://${host}`).origin;
  } catch {
    throw new DispatchError("bad_url", "could not derive canonical origin", 400);
  }
}

/**
 * Smart origin resolution + reachability metadata for `GET /api/connect-qr`:
 * 1. Explicit `?url=...` keeps strict validation on an allowed host (`fallbackUsed: false`).
 * 2. Non-loopback request returns the request's canonical origin (`fallbackUsed: false`).
 * 3. Loopback request prefers valid `publicUrl`, else first `*.ts.net` host in `allowed` (`https://<host>`),
 *    else first non-loopback host in `allowed` (`https://<host>`), else the request's loopback origin.
 */
export function resolveConnectQrTarget(
  rawUrl: string | null,
  req: Request,
  allowed: Set<string>,
  publicUrl?: string | null,
): ResolvedConnectQrTarget {
  if (rawUrl !== null) {
    const url = resolveConnectOrigin(rawUrl, req, allowed);
    return { url, ...classifyConnectReachability(url), fallbackUsed: false };
  }

  const reqOrigin = resolveConnectOrigin(null, req, allowed);
  const reqHost = hostnameFromHostHeader(req.headers.get("host")?.trim() || new URL(req.url).host);
  if (reqHost && !isLoopbackHost(reqHost)) {
    return { url: reqOrigin, ...classifyConnectReachability(reqOrigin), fallbackUsed: false };
  }

  const publicOrigin = parsePublicUrl(publicUrl);
  if (publicOrigin && isAllowedHost(new URL(publicOrigin).host, allowed)) {
    return { url: publicOrigin, ...classifyConnectReachability(publicOrigin), fallbackUsed: true };
  }

  const allowedList = [...allowed];
  const tsHost = allowedList.find((h) => !isLoopbackHost(h) && h.length > 7 && h.endsWith(".ts.net"));
  if (tsHost) {
    try {
      const origin = new URL(`https://${tsHost}`).origin;
      return { url: origin, ...classifyConnectReachability(origin), fallbackUsed: true };
    } catch {
      /* ignore malformed entry */
    }
  }

  const remoteHost = allowedList.find((h) => !isLoopbackHost(h));
  if (remoteHost) {
    const hostPart = remoteHost.includes(":") && !remoteHost.startsWith("[") ? `[${remoteHost}]` : remoteHost;
    try {
      const origin = new URL(`https://${hostPart}`).origin;
      return { url: origin, ...classifyConnectReachability(origin), fallbackUsed: true };
    } catch {
      /* ignore malformed entry */
    }
  }

  return { url: reqOrigin, ...classifyConnectReachability(reqOrigin), fallbackUsed: false };
}

const STATIC_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".webp": "image/webp",
  ".txt": "text/plain; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".map": "application/json",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
};

export interface AppOptions {
  /**
   * Owner-configured Web Push (#411 PR3). undefined = from SWIPEDUCK_WEB_PUSH_SUBJECT (off when unset,
   * D6); null = off. Never used for demo or read-only mode.
   */
  webPush?: WebPushOptions | null;
  publicDir?: string;
  androidUpdateDir?: string | null;
  /** Overrides the advertised client bundle hash (tests); defaults to the built ASSET_VERSION. */
  assetVersion?: string;
  runner?: Runner;
  actionRunners?: import("./actions").ActionRunners;
  mediaPolicy?: MediaPolicy;
  allowedHosts?: Set<string> | Iterable<string>;
  /** Canonical public origin (`SWIPEDUCK_PUBLIC_URL`) for Smart Live QR; its host is auto-trusted when valid. */
  publicUrl?: string | null;
  token?: string;
  liveEnabled?: boolean;
  log?: (msg: string) => void;
  adapterOptions?: AdapterOptions;
  /** Lexicon path (default: SWIPEDUCK_LEXICON_PATH, then an existing ~/.agents/owner-lexicon/LEXICON.md, then <data dir>/lexicon.md). null disables disk lexicon entirely. */
  lexiconPath?: string | null;
  /**
   * Orca bot pictures (default: ~/.orca/bots + Orca.app assets, read only; uploaded pictures are
   * also kept in <data dir>/orca-avatar-copies so a picture deleted from a bot's folder still shows).
   */
  botAvatars?: BotAvatars;
  /**
   * Offline preview (default: SWIPEDUCK_DEMO=1, otherwise false): the built-in sample deck and
   * memory lexicon answer every route without calling Orca, while responses say `mode: "live"`.
   */
  demoMode?: boolean;
  /** Enable `/api/demo-share/*` control endpoints (default: true on live servers, always false when demoMode is true). */
  demoShareEnabled?: boolean;
  /** Optional overrides for the server's `DemoShareManager` (e.g. injectable interfaces/clock for tests). */
  demoShareOptions?: DemoShareManagerOptions;
  /** Card sources (default: SWIPEDUCK_PROVIDERS, else "auto"). See resolveProviders. */
  providers?: ProviderMode;
  /** Inbox Bearer token (default: SWIPEDUCK_INBOX_TOKEN, then the token file). */
  inboxToken?: string;
  /** Inbox token file (default: SWIPEDUCK_INBOX_TOKEN_FILE, then <data dir>/inbox-token). */
  inboxTokenPath?: string;
  /** Inbox store (default: SWIPEDUCK_INBOX_STORE, then <data dir>/inbox.json); null = memory only. */
  inboxStorePath?: string | null;
  /** Default agent label for inbox asks that send no `agent`. */
  inboxDefaultAgent?: string;
  /**
   * Answer history file (default <data dir>/history.json). null = memory only. Memory only as well in
   * demo mode and when the inbox store is memory only (inboxStorePath: null), unless set explicitly.
   */
  historyStorePath?: string | null;
  /** Rail order/visibility prefs file (default <data dir>/rail-prefs.json). null = memory only. */
  railPrefsPath?: string | null;
  /** Quick replies file (default <data dir>/quick-replies.json). null = memory only. */
  quickRepliesPath?: string | null;
  /**
   * Question-gate state file (default <data dir>/question-gate.json). null = memory only. Memory only as
   * well in demo mode and when the inbox store is memory only, unless set explicitly.
   */
  questionGatePath?: string | null;
  /** Switch position when no question-gate state exists yet (default: on, unless SWIPEDUCK_QUESTION_GATE=off). */
  questionGateEnabled?: boolean;
  /** Read-only, in-process projection. Only installed for an explicitly started Codex desk. */
  codexReceipt?: (item: HistoryRecord) => CodexReceipt | undefined;
  /** Live stream keepalive / Orca fingerprint poll interval (ms). Defaults 25 s / 10 s. */
  sseKeepaliveMs?: number;
  ssePollMs?: number;
  /** Optional single-RPC wait cap for Streamable HTTP `/mcp` (defaults to SWIPEDUCK_MCP_MAX_WAIT_SECONDS or 45 s). */
  mcpMaxWaitSeconds?: number;
  /** Optional PDF renderer override (defaults to system Poppler -> Ghostscript auto-detection). */
  pdfRenderer?: PdfRenderer;
  /** Optional Agent Chat attachment directory (default: `<dirname(history.path)>/chat-attachments`, or null in memory/demo mode). */
  chatAttachmentsDir?: string | null;
  /**
   * Media kept for the newest answered questions (union of newest global N and newest per-bot M,
   * Item #445). Default: `<dirname(history.path)>/history-media`, or memory only when the history
   * is memory only.
   */
  historyMediaDir?: string | null;
  /** Answered questions per bot that keep media (default: SWIPEDUCK_HISTORY_MEDIA_KEEP, else 3). */
  historyMediaKeep?: number;
  /** Newest answered questions across all bots that keep media (default: SWIPEDUCK_HISTORY_MEDIA_KEEP_GLOBAL, else 10; 0 when historyMediaKeep is 0 and unset). */
  historyMediaKeepGlobal?: number;
  /** Total bytes of kept history media across all bots (default: 200 MiB, like chat attachments). */
  historyMediaTotalMaxBytes?: number;
  /** Optional total quota cap in bytes for Agent Chat attachments (default: 200 MiB). */
  chatAttachmentsTotalMaxBytes?: number;
  /** Optional max LRU entries for Bot reply local-file attachment registry (default: 512). */
  botReplyAttachmentsMaxEntries?: number;
  /** Optional persistent index path for Bot reply local-file attachments (default <history dir>/bot-reply-attachments.json; null = memory only). */
  botReplyAttachmentsStorePath?: string | null;
  /** Chat read-state JSON path (default <history dir>/chat-read-state.json; null = memory only). */
  chatReadStatePath?: string | null;
  /** Persistent inbox chat channel store path (default <history dir>/inbox-channels.json; null = memory only). */
  inboxChannelsPath?: string | null;
  /** Clock for inbox chat channel liveness (tests). */
  inboxChatNow?: () => number;
  /** Persistent agent activity store path (default <dataDir>/agent-activity.json; null = memory only). */
  agentActivityPath?: string | null;
  /** Clock for agent activity liveness & throttled persistence (tests). */
  agentActivityNow?: () => number;
  /** Throttle interval for agent-activity.json writes in ms (default 60,000 ms; tests). */
  agentActivityFlushIntervalMs?: number;
  /** Active liveness threshold in ms (default AGENT_ACTIVE_WINDOW_MS = 15 min; tests). */
  agentActivityWindowMs?: number;
  /** Persistent per-agent token store path (default SWIPEDUCK_AGENT_TOKENS_PATH or `<dataDir>/agent-tokens.json`; null = memory only). */
  agentTokensPath?: string | null;
  /** Clock for per-agent token expiry, rotation grace, and lastUsedAt (tests). */
  agentTokensNow?: () => number;
  /** Throttle interval for per-agent token `lastUsedAt` writes in ms (default 60,000 ms; tests). */
  agentTokensLastUsedFlushMs?: number;
  /** Env override for per-agent token store (`SWIPEDUCK_ALLOW_LEGACY_TOKEN` / `SWIPEDUCK_DISABLE_LEGACY_TOKEN`; tests). */
  agentTokensEnv?: NodeJS.ProcessEnv;
  /** Cooldown between background Orca unread sync passes in ms (default 2500). */
  chatUnreadSyncCooldownMs?: number;
  /** Short TTL cache window for Orca bot chats list in ms (default 8000; 0 disables). */
  chatCacheTtlMs?: number;
  /** The watch of a bot's chats after a card answer (window, gaps, clock and timer hooks for tests). */
  chatAnswerWatch?: AnswerWatchOptions;
  /**
   * Notification sender (#411). PR3 supplies the Web Push sender when SWIPEDUCK_WEB_PUSH_SUBJECT is
   * set (D6); tests inject a fake. Without one no NotificationHub exists and nothing extra is polled.
   */
  notifySink?: NotifySink | null;
  /** Notification coalescing window in ms (default NOTIFY_COALESCE_MS = 2000). */
  notifyCoalesceMs?: number;
  /** Notification batch max-wait override in ms (tests). */
  notifyBatchMaxWaitMs?: number;
  /** Notification settings file path; null = memory only. Default: SWIPEDUCK_NOTIFY_SETTINGS_PATH / <dataDir>/notify-settings.json. */
  notifySettingsPath?: string | null;
  /** Clock for notification presence expiry (tests). */
  notifyNow?: () => number;
  /** Zero-secret telemetry JSONL path (default <dataDir>/metrics-events.jsonl; null = memory only). */
  metricsPath?: string | null;
  /** Clock for metrics events and window filtering (tests). */
  metricsNow?: () => number;
}

export type ProviderMode = "auto" | "all" | "orca" | "inbox";
export const PROVIDER_MODES: readonly ProviderMode[] = ["auto", "all", "orca", "inbox"];

export interface Providers {
  orca: boolean;
  inbox: boolean;
}

/**
 * Which card sources run. The demo fixture and SWIPEDUCK_LIVE=0 run none (unchanged behaviour).
 * - auto: inbox always; Orca when a runner was injected or the Orca CLI binary exists, so a machine
 *   without Orca serves inbox cards with 200 instead of 502 orca_unavailable.
 * - all: both, even without the Orca CLI (its errors then surface as before).
 * - orca / inbox: only that one.
 */
export function resolveProviders(mode: ProviderMode, ctx: { liveEnabled: boolean; demoMode: boolean; runnerInjected: boolean; orcaInstalled: () => boolean }): Providers {
  if (ctx.demoMode || !ctx.liveEnabled) return { orca: false, inbox: false };
  switch (mode) {
    case "all":
      return { orca: true, inbox: true };
    case "orca":
      return { orca: true, inbox: false };
    case "inbox":
      return { orca: false, inbox: true };
    default:
      return { orca: ctx.runnerInjected || ctx.orcaInstalled(), inbox: true };
  }
}

function orcaBinExists(): boolean {
  try {
    const bin = resolveOrcaBin();
    return existsSync(bin) && statSync(bin).isFile();
  } catch {
    return false;
  }
}

export interface SelfTest {
  ok: boolean;
  checks: Record<string, boolean>;
}

export interface App {
  fetch: (req: Request) => Promise<Response>;
  token: string;
  adapter: OrcaAdapter;
  registry: MediaRegistry;
  selfTest: SelfTest;
  /** True when the server runs the offline preview (SWIPEDUCK_DEMO=1 / demoMode). */
  demoMode: boolean;
  /** Demo-mode dispatches. `body` is the message LIVE would have sent (decisions on known cards). */
  sandboxLog: Array<{ kind: "decide" | "comment" | "clarify"; cardId: string; at: number; detail: string; body?: string }>;
  /** LIVE lexicon (LEXICON.md) — null when the path was refused. */
  lexicon: Lexicon | null;
  lexiconSync: LexiconSyncScheduler;
  /** Demo-mode lexicon: memory only, never written to a file. */
  sandboxLexicon: Lexicon;
  /** Real Orca mascots for the bot rail, card headers and sheets (both modes). */
  avatars: BotAvatars;
  /** Active card sources. */
  providers: Providers;
  /** Generic HTTP inbox (null when the inbox provider is off or its token could not be set up). */
  inbox: GenericInbox | null;
  /** Card sources behind the deck (queue merge, answer routing, history). */
  providerRegistry: ProviderRegistry;
  /** Live stream hub (`GET /api/events`). */
  events: EventHub;
  /** Web Push sender (null unless configured; see AppOptions.webPush). */
  webPush: WebPushService | null;
  /** Recorded answers (Orca / demo); inbox answers come from the inbox store. */
  history: HistoryStore;
  /** Persisted bot rail order & visibility preferences (<data dir>/rail-prefs.json). */
  railPrefs: RailPrefsStore;
  /** The owner's quick replies (<data dir>/quick-replies.json). */
  quickReplies: QuickRepliesStore;
  /** Holds incomplete questions back from the owner once (<data dir>/question-gate.json). */
  questionGate: QuestionGate;
  /** Isolated 30-minute LAN guest demo share manager (null when disabled or in demoMode). */
  demoShare: DemoShareManager | null;
  /** Chat unread tracking service. */
  chatUnread: ChatUnreadService;
  /** Persistent inbox chat channel registry (null when inbox provider is off). */
  inboxChats: InboxChats | null;
  /** Per-agent last-activity tracker for liveness and GET /api/inbox/health. */
  agentActivity: AgentActivityTracker;
  /** Per-agent access token store (SHA-256 hashes only, 0600, fail-closed). */
  agentTokens: AgentTokenStore;
  /** Background notification hub (null in demo / LIVE off / no sender). */
  notifyHub: NotificationHub | null;
  notifySettings: NotifySettingsStore;
  /** Zero-secret telemetry log and metrics aggregator (GET /api/inbox/metrics). */
  metrics: MetricsStore;
  /** Immediately invalidates server-side bot list & chat destination caches. */
  invalidateChatCache: () => void;
}

/** The sample card behind `POST /api/test-card`: clearly labelled, harmless to answer, nothing waits for it. */
export const TEST_CARD_ASK = {
  agent: "SwipeDuck",
  title: "テストカード（Test card）— 何を選んでも安全です",
  decide: "この端末にカードが届くかを確かめる（Check that cards reach this device）",
  stopped: "何も止まっていません（Nothing is blocked）",
  reassurance: "サンプルです。答えても取り下げても、どのエージェントにも何も送られません。",
  options: [
    { label: "届いた（Arrived）", effect: "テストカードが消えます", agentDoes: "何もしません（サンプル）", youDo: "なし", reversible: true },
    { label: "もう一度（Again）", effect: "このカードを閉じます。もう一枚は設定から出せます", agentDoes: "何もしません（サンプル）", reversible: true },
  ],
  recommended: 0,
  code: [{ label: "example.diff", lang: "diff", content: "- deck: polling\n+ deck: live (SSE)" }],
} as const;

// The first in-app practice asks one short, harmless question in the UI
// language. Keep the detailed integration sample for callers of /api/test-card.
function practiceAsk(locale: string | null) {
  if (locale !== "ja" && locale !== "en") return structuredClone(TEST_CARD_ASK);
  const ja = locale === "ja";
  return {
    agent: "SwipeDuck",
    title: ja ? "テストカード" : "Test card",
    decide: ja ? "ひと息つくなら、どちらにしますか？" : "What would you like on your break?",
    stopped: ja ? "練習用のカードです。回答はエージェントに届きません。" : "Practice card. Your answer won't go to an agent.",
    reassurance: ja ? "選んで確定したあとも、8秒間は取り消せます。" : "Choose a drink and confirm. You have 8 seconds to undo.",
    options: (ja ? ["コーヒー", "紅茶"] : ["Coffee", "Tea"]).map((label) => ({ label, reversible: true })),
  };
}

/** Bun's server handle, when the app runs under Bun.serve (lets a long-poll extend its idle timeout). */
type ServerHandle = { timeout?: (req: Request, seconds: number) => void };

function jsonText(text: string, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(text, {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS, ...extra },
  });
}

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return jsonText(JSON.stringify(data), status, extra);
}

/** Fields that actually expose the owner's resolution/answer (used to guard readBackAt stamping). */
const RESOLUTION_EXPOSING_FIELDS: ReadonlySet<string> = new Set([
  "resolution",
  "answers",
  "clarify",
  "comment",
  "note",
  "summary",
  "answerSummary",
  "appliedDefault",
  "actionOutcome",
]);

function fail(status: number, code: string, error: string, extra: Record<string, string> = {}): Response {
  return json({ ok: false, code, error }, status, extra);
}

/**
 * Reads a JSON object body. A top-level array, primitive or null is a 400 `bad_body` (never a 500
 * from a handler dereferencing it); `allowNull` keeps an explicit `null` for optional bodies.
 */
async function readJson<T>(req: Request, allowNull = false, maxBytes = MAX_BODY_BYTES): Promise<T> {
  const mediaType = (req.headers.get("content-type") ?? "").split(";", 1)[0]!.trim().toLowerCase();
  if (mediaType !== "application/json") throw new DispatchError("content_type", "Content-Type must be application/json", 415);
  let buf: Uint8Array;
  try {
    buf = await readBoundedBytes(req, maxBytes);
  } catch (e) {
    if (e instanceof BodyTooLargeError) throw new DispatchError("too_large", "body too large", 413);
    throw e;
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(buf));
  } catch {
    throw new DispatchError("bad_json", "invalid JSON body", 400);
  }
  if (value === null && allowNull) return value as T;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new DispatchError("bad_body", "body must be a JSON object", 400);
  }
  return value as T;
}


/** <data dir>/orca-avatar-copies, or null when this app keeps no state on disk (or the path is refused). */
function avatarCopiesDir(memoryOnly: boolean, log: (msg: string) => void): string | null {
  if (memoryOnly) return null;
  try {
    return checkStatePath(join(resolveDataDir(), AVATAR_COPIES_DIRNAME), "bot avatar copies dir");
  } catch (e) {
    log(`[bot-avatars] not keeping copies: ${(e as Error).message.slice(0, 120)}`);
    return null;
  }
}

export function createApp(opts: AppOptions = {}): App {
  const publicDir = realpathSync(opts.publicDir ?? resolve(import.meta.dir, "../../public"));
  const rawPublicUrl =
    opts.publicUrl !== undefined
      ? opts.publicUrl
      : opts.allowedHosts !== undefined
        ? null
        : (envValue("PUBLIC_URL") ?? null);
  const publicOrigin = parsePublicUrl(rawPublicUrl);
  const allowed = opts.allowedHosts
    ? normalizeAllowedHosts(opts.allowedHosts, publicOrigin)
    : buildAllowedHosts(undefined, publicOrigin ?? undefined);
  const token = opts.token ?? mintToken();
  // Independent per-server random browser session cookie minted at startup for authenticated GET/HEAD attachment reads.
  const sessionCookieToken = mintToken();
  const androidUpdateDir = opts.androidUpdateDir === undefined ? envValue("ANDROID_UPDATE_DIR") : opts.androidUpdateDir;
  const androidDistribution = {
    directory: androidUpdateDir?.trim() ? androidUpdateDir : null,
    publicDir, publicOrigin, allowed, sessionCookieToken,
  };
  /** Web Push enrollment origin: an allowlisted HTTPS origin, or http on a loopback host (secure context). */
  const isPushOrigin = (origin: string | null): boolean => {
    if (!origin || !isAllowedOrigin(origin, allowed)) return false;
    const url = new URL(origin);
    return url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname));
  };
  const policy = opts.mediaPolicy ?? buildMediaPolicy();
  const registry = new MediaRegistry(policy);
  const pdfRenderer = opts.pdfRenderer ?? new PdfRenderer();
  const log = opts.log ?? (() => {});
  const runner = opts.runner ?? bunRunner(resolveOrcaBin(), ORCA_TIMEOUT_MS, { log });
  const liveEnabled = opts.liveEnabled ?? envValue("LIVE") !== "0";
  const demoMode = opts.demoMode ?? envValue("DEMO") === "1";
  const questionGatePath = opts.questionGatePath !== undefined ? opts.questionGatePath : demoMode || !liveEnabled || opts.inboxStorePath !== undefined || opts.runner !== undefined ? null : undefined;
  // An explicit inbox store or an injected Orca runner means a test, a preview or a dedicated desk:
  // nothing is written to the owner's data dir and the gate is opt-in.
  const questionGateEnabled = opts.questionGateEnabled ?? (opts.inboxStorePath !== undefined || opts.runner !== undefined ? false : undefined);
  let questionGate: QuestionGate;
  try {
    questionGate = new QuestionGate({ path: questionGatePath, defaultEnabled: questionGateEnabled, log });
  } catch (e) {
    log(`[question-gate] ${(e as Error).message.slice(0, 200)}; keeping its state in memory`);
    questionGate = new QuestionGate({ path: null, defaultEnabled: questionGateEnabled, log });
  }
  const actionRunners = opts.actionRunners ?? opts.adapterOptions?.actionRunners ?? { orca: runner };
  const adapter = new OrcaAdapter(runner, (p, name) => registry.register(p, name), { ...opts.adapterOptions, actionRunners, gate: questionGate });
  const demoShareAllowed = !demoMode && (opts.demoShareEnabled ?? liveEnabled);
  const demoShare = demoShareAllowed
    ? new DemoShareManager({ publicDir, log, ...opts.demoShareOptions })
    : null;
  /**
   * The backend a request runs on. The client is always LIVE; demoMode answers from the
   * sample deck. An explicit "sandbox" without demoMode is refused rather than simulated.
   */
  const backendFor = (requested: unknown): RunMode => {
    if (requested !== undefined && requested !== null && requested !== "live" && requested !== "sandbox") {
      throw new DispatchError("bad_mode", 'mode must be "live"', 400);
    }
    if (requested === "sandbox" && !demoMode) throw new DispatchError("demo_disabled", "the sample deck needs SWIPEDUCK_DEMO=1", 400);
    return demoMode ? "sandbox" : "live";
  };
  const backendParam = (url: URL): RunMode => backendFor(url.searchParams.get("mode") ?? undefined);
  const sandboxLog: App["sandboxLog"] = [];
  let lexiconPath: string | null = null;
  let lexiconError = "";
  if (opts.lexiconPath !== null) {
    try {
      lexiconPath = resolveLexiconPath(opts.lexiconPath ?? envValue("LEXICON_PATH"));
    } catch (e) {
      lexiconError = (e as Error).message;
      log(`[lexicon] ${lexiconError}`);
    }
  }
  const syncConfig = loadLexiconSyncConfig(process.env);
  const lexiconSync = new LexiconSyncScheduler(syncConfig, demoMode ? null : lexiconPath, log);
  if (syncConfig.configError) log(`[lexicon-sync] ${syncConfig.configError}`);
  const lexicon = lexiconPath
    ? new Lexicon(lexiconPath, undefined, lexiconSync.getStatus().enabled ? ({ reason }) => lexiconSync.schedule(reason) : undefined)
    : null;
  const sandboxLexicon = new Lexicon(null);
  const captures = new ClarifyCaptureStore(loadClarifyCaptureConfig(demoMode ? {} : process.env, resolveDataDir()), opts.log);

  // ---- providers + inbox ---------------------------------------------------
  let providerMode: ProviderMode = "auto";
  const requestedProviders = (opts.providers ?? envValue("PROVIDERS") ?? "auto").trim().toLowerCase();
  if ((PROVIDER_MODES as readonly string[]).includes(requestedProviders)) providerMode = requestedProviders as ProviderMode;
  else log(`[providers] unknown SWIPEDUCK_PROVIDERS value; using auto`);
  const providers = resolveProviders(providerMode, { liveEnabled, demoMode, runnerInjected: opts.runner !== undefined, orcaInstalled: orcaBinExists });
  let inbox: GenericInbox | null = null;
  let inboxToken = "";
  let inboxError = "";
  if (providers.inbox) {
    try {
      inboxToken = resolveInboxToken({ token: opts.inboxToken, path: opts.inboxTokenPath }).token;
      inbox = new GenericInbox({ actionRunners, storePath: opts.inboxStorePath, register: (p, name) => registry.register(p, name), log });
    } catch (e) {
      // Never log the token; the message only names the failing step.
      inboxError = (e as Error).message.slice(0, 200);
      inbox = null;
      inboxToken = "";
      log(`[inbox] disabled: ${inboxError}`);
    }
  }
  const inboxDefaultAgent = opts.inboxDefaultAgent ?? envValue("AGENT_NAME");
  const avatars = opts.botAvatars ?? (demoMode ? new BotAvatars({ botsDir: "", assetsDir: "" }) : new BotAvatars({ copiesDir: avatarCopiesDir(opts.inboxStorePath === null, log), log }));

  // ---- card sources, history, live stream ----------------------------------
  const historyPath = opts.historyStorePath !== undefined ? opts.historyStorePath : demoMode || opts.inboxStorePath === null ? null : undefined;
  let history: HistoryStore;
  try {
    history = new HistoryStore({ path: historyPath, log });
  } catch (e) {
    log(`[history] ${(e as Error).message.slice(0, 200)}; keeping history in memory`);
    history = new HistoryStore({ path: null, log });
  }
  for (const row of history.list(Number.MAX_SAFE_INTEGER).reverse()) {
    if (row.source === "orca" && row.actionEventId && row.actionOutcome?.status === "executed")
      adapter.restoreAction(row.cardId, row.actionEventId, row.answeredAt);
    if (row.source === "orca" && row.sentEventId)
      adapter.restoreSent(row.cardId, row.sentEventId, row.answeredAt);
  }
  for (const receipt of history.listReceipts(Number.MAX_SAFE_INTEGER).reverse()) {
    if (receipt.state === "unknown_after_send" && receipt.sentEventId && receipt.cardId.startsWith(ORCA_CARD_PREFIX))
      adapter.restoreSent(receipt.cardId, receipt.sentEventId, receipt.at);
  }
  const railPrefsPath = opts.railPrefsPath !== undefined ? opts.railPrefsPath : demoMode || opts.inboxStorePath === null ? null : undefined;
  let railPrefs: RailPrefsStore;
  try {
    railPrefs = new RailPrefsStore({ path: railPrefsPath, log });
  } catch (e) {
    log(`[rail-prefs] ${(e as Error).message.slice(0, 200)}; keeping rail prefs in memory`);
    railPrefs = new RailPrefsStore({ path: null, log });
  }
  // The demo and a server with LIVE off neither read nor write the owner's file; the browser keeps its own copy.
  const quickRepliesReadOnly = demoMode || !liveEnabled;
  const quickRepliesPath = quickRepliesReadOnly ? null : opts.quickRepliesPath !== undefined ? opts.quickRepliesPath : opts.inboxStorePath === null ? null : undefined;
  let quickReplies: QuickRepliesStore;
  try {
    quickReplies = new QuickRepliesStore({ path: quickRepliesPath, log });
  } catch (e) {
    log(`[quick-replies] ${(e as Error).message.slice(0, 200)}; keeping quick replies in memory`);
    quickReplies = new QuickRepliesStore({ path: null });
  }
  const inboxDisabledReason = inboxError ? "the inbox is unavailable on this server" : "the inbox provider is off (SWIPEDUCK_PROVIDERS)";
  let chatAttachments: ChatAttachmentStore | null = null;
  if (!demoMode && liveEnabled) {
    const attachDir =
      opts.chatAttachmentsDir !== undefined
        ? opts.chatAttachmentsDir
        : history.path
          ? join(dirname(history.path), CHAT_ATTACH_DIR_NAME)
          : null;
    try {
      chatAttachments = new ChatAttachmentStore({
        dir: attachDir,
        totalMaxBytes: opts.chatAttachmentsTotalMaxBytes,
        log,
      });
    } catch (e) {
      log(`[chat-attachments] ${(e as Error).message.slice(0, 200)}; falling back to memory`);
      chatAttachments = new ChatAttachmentStore({
        dir: null,
        totalMaxBytes: opts.chatAttachmentsTotalMaxBytes,
        log,
      });
    }
  }
  // Demo mode uses an isolated in-memory store (zero disk writes); live mode shares chatAttachments.
  const commentAttachments: ChatAttachmentStore | null = demoMode
    ? new ChatAttachmentStore({
        dir: null,
        totalMaxBytes: Math.min(opts.chatAttachmentsTotalMaxBytes ?? 32 * 1024 * 1024, 64 * 1024 * 1024),
        log,
      })
    : chatAttachments;
  // Media of the newest answered questions (global N union per-bot M, Item #445). Demo sample media is referenced only.
  const historyMediaDir = demoMode
    ? null
    : opts.historyMediaDir !== undefined
      ? opts.historyMediaDir
      : history.path
        ? join(dirname(history.path), HISTORY_MEDIA_DIR_NAME)
        : null;
  let historyMedia: HistoryMediaStore;
  try {
    historyMedia = new HistoryMediaStore({
      dir: historyMediaDir,
      keep: opts.historyMediaKeep,
      keepGlobal: opts.historyMediaKeepGlobal,
      totalMaxBytes: opts.historyMediaTotalMaxBytes,
      log,
    });
  } catch (e) {
    log(`[history-media] ${(e as Error).message.slice(0, 200)}; keeping history media in memory`);
    historyMedia = new HistoryMediaStore({
      dir: null,
      keep: opts.historyMediaKeep,
      keepGlobal: opts.historyMediaKeepGlobal,
      totalMaxBytes: opts.historyMediaTotalMaxBytes,
      log,
    });
  }
  const historyMediaSource = (asset: MediaAsset): HistoryMediaSource | null => {
    const url = typeof asset.url === "string" ? asset.url : "";
    const live = /^\/api\/media\/([0-9a-f]{32})$/.exec(url);
    if (live) {
      // Re-validated against the media policy right before the copy.
      const entry = registry.resolve(live[1]!);
      return entry ? { type: "file", realPath: entry.realPath, mime: entry.mime, size: entry.size } : null;
    }
    if (demoMode && /^\/api\/sandbox-media\/[a-z0-9-]+$/.test(url)) return { type: "ref", url };
    return null;
  };
  const registryOpts = { history, log, attachments: commentAttachments, historyMedia, historyMediaSource };
  const providerRegistry = demoMode
    ? new ProviderRegistry([new SandboxProvider(adapter, sandboxLog)], registryOpts)
    : new ProviderRegistry([new OrcaProvider(adapter, providers.orca), new InboxProvider(inbox, inboxDisabledReason)], { ...registryOpts, fallbackId: "orca" });
  function withReceipt(row: HistoryRecord): HistoryRecord {
    if (!opts.codexReceipt || row.source !== "inbox" || row.agent !== "Codex" || row.kind === "cancelled") return row;
    const r = opts.codexReceipt(row);
    if (!r || r.savedAt !== row.answeredAt) return row;
    // Explicit allow-list. Don't expose internal state, thread ids or RPC errors.
    const { savedAt, receivedAt, resumedAt, completedAt, issue, response, preview } = r;
    return { ...row, codexReceipt: { savedAt, receivedAt, resumedAt, completedAt, issue, response, preview } };
  }
  const historyDetail = new HistoryDetailResolver({
    history,
    inbox,
    orcaRunner: demoMode ? null : opts.runner ?? (providers.orca ? bunRunner(resolveOrcaBin(), HISTORY_ORCA_TIMEOUT_MS, { log }) : null),
    withReceipt,
    log,
  });
  // Inbox cards say who is waiting. Only a confirmed turn supplies working
  // status for the dedicated desk. A saved reply alone is not activity.
  function withDeskStatus(bots: BotStatus[]): BotStatus[] {
    if (!opts.codexReceipt) return bots;
    const last = providerRegistry.historyItems(1)[0];
    const r = last && withReceipt(last).codexReceipt;
    if (!r || !last || bots.some(b => b.name === last.agent)) return bots;
    const active = !!r.resumedAt && !r.completedAt && !r.issue;
    return [...bots, { id: "codex-desk", name: last.agent, paused: false, chats: 1, needsYou: 0,
      inProgress: active ? 1 : 0, led: active ? "in-progress" : "idle", selfWorking: active, workerCount: 0, workers: [] }];
  }
  function acknowledge(result: DispatchResult, cardId: string): DispatchResult {
    if (!opts.codexReceipt || !inbox || !result.sent || !cardId.startsWith("inbox:")) return result;
    const a = inbox.get(cardId.slice(6));
    const row = a && inboxHistoryRecord(a);
    if (!row || !withReceipt(row).codexReceipt) return result;
    return { ...result, awaitingReceipt: true, message: "回答を保存しました" };
  }
  // A distinct, bounded log. Answer-only APIs and demo servers cannot dispatch a message.
  const messageLogPath = !demoMode && liveEnabled && history.path ? history.path + ".messages" : null;
  const messageLog = new ChatLog(messageLogPath);
  // Replies placed hours after the bot said them were once dated by the read (#406): date them back,
  // after keeping a copy of the ledger. A failure leaves the ledger as it was.
  try {
    const repaired = messageLogPath ? repairReplyTimes(messageLog, messageLogPath) : null;
    if (repaired) console.log(`[chat] dated ${repaired.fixes.length} reply bubble(s) back; backup ${repaired.backup}`);
  } catch (err) {
    console.error("[chat] reply time repair skipped:", err instanceof Error ? err.message : String(err));
  }
  const botReplyStorePath =
    demoMode || !liveEnabled
      ? null
      : opts.botReplyAttachmentsStorePath !== undefined
        ? opts.botReplyAttachmentsStorePath
        : history.path
          ? join(dirname(history.path), "bot-reply-attachments.json")
          : null;
  let botReplyAttachments: BotReplyAttachmentRegistry | null = null;
  if (!demoMode && liveEnabled) {
    try {
      botReplyAttachments = new BotReplyAttachmentRegistry(policy, {
        maxEntries: opts.botReplyAttachmentsMaxEntries,
        storePath: botReplyStorePath,
        log,
      });
    } catch (e) {
      log(`[bot-reply-attachments] ${(e as Error).message.slice(0, 200)}; keeping index in memory`);
      botReplyAttachments = new BotReplyAttachmentRegistry(policy, {
        maxEntries: opts.botReplyAttachmentsMaxEntries,
        storePath: null,
        log,
      });
    }
    botReplyAttachments.rehydrateFromChatLog(messageLog.all());
  }
  const attachmentResolver: AttachmentResolver | null =
    chatAttachments || botReplyAttachments
      ? {
          resolve: (id: string) => chatAttachments?.resolve(id) ?? botReplyAttachments?.resolve(id) ?? null,
          resolveDetailed: (id: string) => {
            if (chatAttachments) {
              const first = chatAttachments.resolveDetailed(id);
              if (first.ok || first.reason !== "not_found") return first;
            }
            if (botReplyAttachments) {
              return botReplyAttachments.resolveDetailed(id);
            }
            return { ok: false, reason: "not_found" };
          },
        }
      : null;
  const orcaChats = providers.orca
    ? new OrcaChats(adapter, runner, botReplyAttachments, {
        chatsTtlMs: opts.chatCacheTtlMs,
        now: opts.adapterOptions?.now,
      })
    : null;
  const invalidateChatCache = () => {
    adapter.invalidateBotsCache();
    orcaChats?.invalidate();
  };
  const inboxChannelsPath =
    demoMode || !liveEnabled || !inbox
      ? null
      : opts.inboxChannelsPath !== undefined
        ? opts.inboxChannelsPath
        : history.path
          ? join(dirname(history.path), "inbox-channels.json")
          : opts.inboxStorePath
            ? join(dirname(opts.inboxStorePath), "inbox-channels.json")
            : null;
  const agentActivityNow = opts.agentActivityNow ?? Date.now;
  const agentActivityPath =
    demoMode || !liveEnabled
      ? null
      : opts.agentActivityPath !== undefined
        ? opts.agentActivityPath
        : opts.inboxStorePath === null
          ? null
          : history.path
            ? join(dirname(history.path), "agent-activity.json")
            : opts.inboxStorePath
              ? join(dirname(opts.inboxStorePath), "agent-activity.json")
              : undefined;
  const agentActivity = new AgentActivityTracker({
    path: agentActivityPath,
    now: agentActivityNow,
    flushIntervalMs: opts.agentActivityFlushIntervalMs,
    activeWindowMs: opts.agentActivityWindowMs,
    log,
  });
  const agentTokensPath =
    demoMode || !liveEnabled
      ? null
      : opts.agentTokensPath !== undefined
        ? opts.agentTokensPath
        : opts.inboxStorePath === null
          ? null
          : opts.historyStorePath
            ? join(dirname(opts.historyStorePath), "agent-tokens.json")
            : opts.inboxStorePath
              ? join(dirname(opts.inboxStorePath), "agent-tokens.json")
              : undefined; // the store resolves it exactly like `swipeduck token recovery` and `doctor`
  const agentTokens = new AgentTokenStore({
    path: agentTokensPath,
    env: opts.agentTokensEnv,
    now: opts.agentTokensNow,
    lastUsedFlushMs: opts.agentTokensLastUsedFlushMs,
    log,
  });
  const metricsNow = opts.metricsNow ?? Date.now;
  const envMetricsPath = envValue("METRICS_PATH")?.trim() || undefined;
  const metricsPath =
    demoMode || !liveEnabled
      ? null
      : opts.metricsPath !== undefined
        ? opts.metricsPath
        : opts.inboxStorePath === null
          ? null
          : envMetricsPath
            ? envMetricsPath
            : history.path
              ? join(dirname(history.path), "metrics-events.jsonl")
              : opts.inboxStorePath
                ? join(dirname(opts.inboxStorePath), "metrics-events.jsonl")
                : undefined;
  let metrics: MetricsStore;
  try {
    metrics = new MetricsStore({ path: metricsPath, now: metricsNow, log });
  } catch (e) {
    log(`[metrics] store unavailable (${(e as Error).message.slice(0, 120)}); keeping metrics in memory`);
    metrics = new MetricsStore({ path: null, now: metricsNow, log });
  }
  if (inbox) {
    inbox.onChange((e) => {
      if (e.type === "ask_resolved") {
        const kind = e.reason === "expired" ? "expired" : e.status;
        const handling = e.handling ?? "action_required";
        metrics.recordCardSettled({
          source: "inbox",
          agent: e.agent,
          kind,
          handling,
          actionOutcome: e.actionOutcome,
          deliveryMode: handling !== "action_required" || kind === "cancelled" ? "none" : "immediate",
        });
      }
    });
  }
  let eventsRef: EventHub | null = null;
  const inboxChats = inbox
    ? new InboxChats(inbox, messageLog, opts.inboxChatNow ?? Date.now, chatAttachments, {
        storePath: inboxChannelsPath,
        log,
        onChannelChange: (reason) => {
          eventsRef?.publish({ type: "queue_changed", source: "inbox-chat", reason });
        },
        onAgentActivity: (agent) => {
          agentActivity.touch(agent);
        },
      })
    : null;
  const agentChat = new AgentChat(messageLog, providerRegistry, orcaChats, inboxChats, withReceipt, chatAttachments);
  const activityFallbacks = (): Array<{ agent: string; lastActiveAt: number }> => {
    const out: Array<{ agent: string; lastActiveAt: number }> = [];
    if (inbox) {
      for (const a of inbox.list("all")) {
        if (/^swipe(?:deck|duck)$/i.test(a.agent)) continue;
        out.push({ agent: a.agent, lastActiveAt: a.createdAt });
      }
    }
    if (inboxChats) {
      for (const row of inboxChats.latestPollByAgent()) {
        out.push({ agent: row.agent, lastActiveAt: row.lastPollAt });
      }
    }
    return out;
  };
  const activityFallbackMap = (): Map<string, number> => {
    const map = new Map<string, number>();
    for (const fb of activityFallbacks()) {
      const k = normalizeRailAgentKey(fb.agent);
      const prev = map.get(k);
      if (prev === undefined || fb.lastActiveAt > prev) map.set(k, fb.lastActiveAt);
    }
    return map;
  };
  const withChats = (bots: BotStatus[]) => agentChat.inbox?.addBots(bots) ?? bots;
  const withExternalAgents = async (bots: BotStatus[]) => {
    const fallbacks = activityFallbackMap();
    if (orcaChats) {
      // Seed cold rail timestamps through the same TTL cache and in-flight lookup as opening a chat.
      const cold = bots.filter((bot) => !isExternalBot(bot) &&
        !adapter.lastChatActivity(bot.name, bot.id) &&
        (bot.chats > 0 || agentActivity.lastActiveAt(bot.name) || fallbacks.has(normalizeRailAgentKey(bot.name))));
      await mapBounded(cold, QUEUE_CONCURRENCY, async (bot) => {
        try { await orcaChats.list(bot.name); } catch { /* Keep the known activity if Orca is unavailable. */ }
        const at = adapter.lastOrcaActivity(bot.name, bot.id);
        if (at) bot.lastActiveAt = latestActivityAt(bot.lastActiveAt, at);
      });
    }
    return agentActivity.enrichBots(
      enrichRailBots({
        baseBots: withChats(withDeskStatus(bots)),
        historyItems: providerRegistry.historyItems(Number.MAX_SAFE_INTEGER, undefined, "inbox"),
        inboxAsks: inbox?.list("all"),
      }),
      fallbacks,
      agentActivityNow(),
    );
  };
  const chatReadPath =
    demoMode || !liveEnabled
      ? null
      : opts.chatReadStatePath !== undefined
        ? opts.chatReadStatePath
        : history.path
          ? join(dirname(history.path), "chat-read-state.json")
          : null;
  const chatReadStore = new ChatReadStore(chatReadPath, log);
  // Next to the read state: what the answer watch last saw of each watched chat (hashes only).
  const watchLooks = new WatchLookStore(chatReadPath ? join(dirname(chatReadPath), "chat-watch-looks.json") : null, log);
  let notifyHub: NotificationHub | null = null;
  /** Chat unread changed: tell open pages, and let the notification hub look for new replies. */
  const chatUnreadChanged = (reason: string) => {
    eventsRef?.publish({ type: "chat_unread_changed", at: Date.now(), reason });
    if (reason !== "read") notifyHub?.checkChat();
  };
  const chatUnread = new ChatUnreadService({
    log: messageLog,
    readStore: chatReadStore,
    orca: orcaChats,
    syncCooldownMs: opts.chatUnreadSyncCooldownMs,
    onChanged: (reason) => chatUnreadChanged(reason),
    answerWatch: opts.chatAnswerWatch,
    watchLooks,
  });
  if (orcaChats) {
    // After a card answer the bot reports in its chat with no owner message waiting there, so the
    // pending sync never looks: watch that bot's chats for a while (see ANSWER_WATCH_WINDOW_MS).
    adapter.beforeAnswerSend = (card) => chatUnread.beforeAnswer(card.botName);
    adapter.onAnswerSent = (card, meta) => {
      // Orca external delivery always sends `orchestration send --type handoff`, which wakes the Bot.
      metrics.recordDeliveryDispatched({
        targetKind: "orca_chat",
        agent: card.botName,
        batchSize: 1,
        payloadBytes: meta?.payloadBytes ?? 0,
        firstAnsweredAt: metricsNow(),
        deliveryLatencyMs: 0,
        wakeTriggered: true,
      });
      void chatUnread.watchAgent(card.botName);
    };
    // The watch lives in memory; answers kept in the history pick it up again after a restart.
    // (The history keeps a bounded number of answers; one older than the window is ignored.)
    for (const r of history.list(Number.MAX_SAFE_INTEGER)) {
      if (r.source === "orca" && r.agent && r.wakeTriggered !== false) chatUnread.watchAgent(r.agent, r.answeredAt);
    }
    chatUnread.pruneLooks();
  } else {
    adapter.onAnswerSent = (card, meta) => {
      metrics.recordDeliveryDispatched({
        targetKind: "orca_chat",
        agent: card.botName,
        batchSize: 1,
        payloadBytes: meta?.payloadBytes ?? 0,
        firstAnsweredAt: metricsNow(),
        deliveryLatencyMs: 0,
        wakeTriggered: true,
      });
    };
  }
  const assetVersion = opts.assetVersion ?? ASSET_VERSION;
  const events = new EventHub({
    registry: providerRegistry,
    assetVersion,
    keepaliveMs: opts.sseKeepaliveMs,
    pollMs: opts.ssePollMs,
    pollEnabled: liveEnabled && !demoMode,
    log,
    onPoll: async () => {
      await chatUnread.syncPendingOrca();
    },
  });
  eventsRef = events;
  // Web Push (#411 PR3): only with an operator contact (D6) on a LIVE, non-demo server with a card
  // source. It is the NotificationHub's sink; tests may inject another sink instead.
  let webPush: WebPushService | null = null;
  const contact = envValue("WEB_PUSH_SUBJECT")?.trim();
  const pushConfig = opts.webPush === undefined
    ? (contact && opts.inboxStorePath !== null ? { subject: contact } : null)
    : opts.webPush;
  if (pushConfig && !demoMode && liveEnabled && (providers.orca || inbox)) {
    try {
      webPush = new WebPushService(pushConfig, log);
    } catch (e) {
      webPush = null;
      // Store / policy messages never contain a key, an endpoint or a device secret.
      log(
        e instanceof WebPushDisabledError
          ? `[web-push] disabled: ${e.message}`
          : e instanceof PushStoreError
            ? `[web-push] unavailable: ${e.message}`
            : "[web-push] unavailable: check the VAPID contact and private state file",
      );
    }
  }
  const notifySettingsPath = demoMode ? null : opts.notifySettingsPath;
  const currentChatSeq = (): number => messageLog.currentSeq();
  const isChatLogCorrupt = (): boolean =>
    messageLog.isCorrupt() || !liveEnabled || demoMode || (messageLogPath === null && notifySettingsPath !== null);
  let notifySettings: NotifySettingsStore;
  try {
    notifySettings = new NotifySettingsStore({ path: notifySettingsPath, log, currentChatSeq, isChatLogCorrupt });
  } catch (e) {
    log(`[notify-settings] ${(e as Error).message}; using in-memory defaults`);
    notifySettings = new NotifySettingsStore({ path: null, log, currentChatSeq, isChatLogCorrupt });
  }
  const notifySink: NotifySink | null = opts.notifySink ?? webPush;
  // Notifications (#411 / #421 U3): only for a LIVE, non-demo server with a sender and a card source.
  // The hub stays idle (no background polling, no extra CLI calls) until a device subscribes.
  if (notifySink && !demoMode && liveEnabled && (providers.orca || inbox)) {
    const chatSource: ChatSource = {
      summary: () => chatUnread.summary(),
      latestReply: (channelKey) => {
        let newest: { agent: string; title: string; text: string; at: number } | null = null;
        for (const r of messageLog.forChannel(channelKey)) {
          if (r.role === "agent" && (!newest || r.at >= newest.at)) newest = r;
        }
        return newest ? { agent: newest.agent, label: newest.title, text: notifyPlainText(newest.text) } : null;
      },
    };
    const hub = new NotificationHub({
      sink: notifySink,
      chat: chatSource,
      settings: () => notifySettings.get(),
      log,
      now: opts.notifyNow,
      coalesceMs: opts.notifyCoalesceMs,
      batchMaxWaitMs: opts.notifyBatchMaxWaitMs,
      inboxPending: (isMuted) => inbox?.eligiblePendingCount({ excludeLowPriority: true, isMuted }) ?? 0,
      isCardPending: (cardId) => {
        if (cardId.startsWith("inbox:")) return inbox?.get(cardId.slice("inbox:".length))?.status === "pending";
        return adapter.peekCard(cardId) !== null;
      },
      cardPriority: (cardId) => (cardId.startsWith("inbox:") ? (inbox?.priorityOf(cardId.slice("inbox:".length)) ?? "normal") : "normal"),
      oldestPendingAt: (isMuted) => inbox?.oldestPendingAt({ excludeLowPriority: true, isMuted }),
      cardUrgent: (cardId) => {
        const card = cardId.startsWith("inbox:") ? (inbox?.card(cardId.slice("inbox:".length)) ?? null) : adapter.peekCard(cardId);
        return card ? isCardUrgent(card, Date.now()) : false;
      },
      cardExpiresAt: (cardId) => {
        const card = cardId.startsWith("inbox:") ? (inbox?.card(cardId.slice("inbox:".length)) ?? null) : adapter.peekCard(cardId);
        return typeof card?.expiresAt === "number" && Number.isFinite(card.expiresAt) ? card.expiresAt : undefined;
      },
      onActiveChange: (active) => {
        // Orca has no push channel: keep the existing 10 s poller (and its chat sync) running while
        // a device is subscribed. Inbox asks and inbox chat replies arrive without polling.
        adapter.onPendingCards = active && providers.orca ? (snapshot) => hub.observeOrca(snapshot) : undefined;
        events.setBackgroundPolling(active && providers.orca);
      },
    });
    providerRegistry.subscribe((e) => hub.onProviderEvent(e));
    if (notifySink === webPush) webPush.onTargetsChanged(() => hub.syncTargets());
    notifyHub = hub;
    hub.syncTargets();
  }
  const lexiconFor = (mode: RunMode): Lexicon => {
    if (mode === "sandbox") return sandboxLexicon;
    if (!lexicon) throw new DispatchError("lexicon_unavailable", lexiconError || "lexicon unavailable", 503);
    return lexicon;
  };
  /** Lexicon entries for annotation; a broken LIVE lexicon never blocks the queue. */
  const entriesFor = (mode: RunMode) => {
    try {
      return lexiconFor(mode).entries();
    } catch (e) {
      log(`[lexicon] ${(e as Error).message}`);
      return [];
    }
  };

  /** Safe auto-backfill: fills pending lexicon notes from bot-supplied card terms without ever breaking callers. */
  const backfillFromTerms = async (mode: RunMode, terms: ReadonlyArray<{ word: string; note: string; source?: string }>): Promise<void> => {
    const lex = mode === "sandbox" ? sandboxLexicon : lexicon;
    if (!lex) return;
    const candidateTerms = terms.filter((t) => t.source !== "lexicon" && t.word && t.note);
    if (!candidateTerms.length) return;
    try {
      await lex.backfillNotes(candidateTerms);
    } catch (e) {
      log(`[lexicon] backfill failed: ${(e as Error).message}`);
    }
  };

  const indexPath = join(publicDir, "index.html");

  // ---- startup self-test ---------------------------------------------------
  const home = homedir();
  const checks: Record<string, boolean> = {
    indexHtml: existsSync(indexPath) && readFileSync(indexPath, "utf8").includes(TOKEN_PLACEHOLDER),
    clientBundle: existsSync(join(publicDir, "dist", "app.js")),
    manifest: existsSync(join(publicDir, "manifest.webmanifest")),
    serviceWorker: existsSync(join(publicDir, "sw.js")),
    hostAllowlist: isAllowedHost("127.0.0.1:4177", allowed) && !isAllowedHost("evil.example:4177", allowed),
    credentialDenylist: !checkMediaPath(join(home, ".ssh", "id_ed25519"), policy).ok && !checkMediaPath(join(home, ".aws", "credentials"), policy).ok,
    traversalBlocked: !checkMediaPath(join(publicDir, "..", "package.json"), policy).ok,
    tokenStrength: token.length >= 32,
    lexiconPath: opts.lexiconPath === null || lexicon !== null,
    // Inbox off, or on with a token at least as strong as the session token (32+ chars).
    inboxAuth: !providers.inbox || (inbox !== null && inboxToken.length >= 32),
  };
  const selfTest: SelfTest = { ok: Object.values(checks).every(Boolean), checks };

  const staticFiles = new StaticFiles();

  /** The page itself: never cached, never a 304 (it carries this server's session token). */
  function serveIndex(req: Request): Response {
    const html = readFileSync(indexPath, "utf8").replace(TOKEN_PLACEHOLDER, token);
    // Safe to compress with the token inside: the rest is the build's own text, nothing from the request.
    const packed = acceptsGzip(req.headers.get("accept-encoding"));
    return new Response(packed ? gzip(new TextEncoder().encode(html)) : html, {
      headers: {
        ...(packed ? { "Content-Encoding": "gzip" } : {}),
        Vary: "Accept-Encoding",
        "Content-Type": STATIC_TYPES[".html"]!,
        "Cache-Control": "no-store",
        "Content-Security-Policy": PAGE_CSP,
        "Set-Cookie": `${SESSION_COOKIE_NAME}=${sessionCookieToken}; HttpOnly; SameSite=Strict; Path=/api/${isHttps(req, publicOrigin) ? "; Secure" : ""}`,
        ...SECURITY_HEADERS,
      },
    });
  }

  /**
   * Enforces authentication on GET/HEAD /api/comment/attachment/:id and /api/agent/attachment/:id:
   * - If an Authorization header is present, it MUST be a token `/api/inbox/*` would accept right now
   *   (a per-agent token, limited to that agent's files, or the shared one while it is still allowed);
   *   a wrong Bearer returns 401 + Cache-Control: no-store even when a valid session cookie is sent.
   * - Otherwise requires EITHER a valid X-SwipeDeck-Token header OR the valid HttpOnly session cookie.
   */
  function authorizeAttachmentRead(req: Request, attId: string): { denied: Response } | { principal: InboxPrincipal | null } {
    if (req.headers.has("authorization")) {
      const auth = guardInbox(req);
      if (!auth.ok) return { denied: fail(401, "unauthorized", "invalid bearer token") };
      requireScope(auth.principal, "asks", "chat");
      const refused = refuseForeignAttachment(attId, auth.principal);
      return refused ? { denied: withPrincipalHeaders(refused, auth.principal) } : { principal: auth.principal };
    }
    const signedIn = { principal: null };
    const csrfHeader = req.headers.get(CSRF_HEADER) ?? "";
    if (csrfHeader && tokensEqual(csrfHeader, token)) return signedIn;
    const cookieVal = parseCookie(req.headers.get("cookie"), SESSION_COOKIE_NAME);
    if (cookieVal && tokensEqual(cookieVal, sessionCookieToken)) return signedIn;
    return { denied: fail(401, "unauthorized", "authentication required") };
  }

  async function serveStatic(pathname: string, req: Request): Promise<Response> {
    let rel: string;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      return fail(400, "bad_path", "bad path");
    }
    if (rel.includes("\0") || rel.split("/").includes("..")) return fail(404, "not_found", "not found");
    const candidate = normalize(join(publicDir, rel));
    let real: string;
    try {
      real = realpathSync(candidate);
    } catch {
      return fail(404, "not_found", "not found");
    }
    if (!(real === publicDir || real.startsWith(publicDir + sep)) || !statSync(real).isFile()) return fail(404, "not_found", "not found");
    if (real === indexPath) return serveIndex(req);
    const ext = extname(real).toLowerCase();
    const type = STATIC_TYPES[ext];
    if (!type) return fail(404, "not_found", "not found");
    const headers: Record<string, string> = { "Content-Type": type, ...SECURITY_HEADERS };
    headers["Cache-Control"] = rel === "/sw.js" ? "no-cache" : "public, max-age=300";
    if (rel === "/sw.js") headers["Service-Worker-Allowed"] = "/";
    return staticFiles.respond(req, real, ext, headers);
  }

  function serveMedia(id: string, req: Request, url: URL): Response {
    const entry = registry.resolve(id);
    if (!entry) return fail(404, "not_found", "unknown media id");
    const isPdf = entry.mime === "application/pdf";
    const download = isDownloadRequested(url);
    const headers: Record<string, string> = {
      "Content-Type": entry.mime,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=600",
      // Raw PDF opens in a browser tab without `sandbox` (which blocks Chromium's PDF viewer);
      // SVG and all other media keep strict sandbox CSP.
      "Content-Security-Policy": isPdf
        ? "default-src 'none'; object-src 'self'; frame-ancestors 'none'"
        : "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
      "Content-Disposition": download ? contentDispositionAttachment(entry.name, entry.mime) : "inline",
      ...SECURITY_HEADERS,
    };
    const range = parseRange(req.headers.get("range"), entry.size);
    if (range === "unsatisfiable") {
      return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${entry.size}` } });
    }
    const file = Bun.file(entry.realPath);
    if (range) {
      const len = range.end - range.start + 1;
      const rangeHeaders = { ...headers, "Content-Range": `bytes ${range.start}-${range.end}/${entry.size}`, "Content-Length": String(len) };
      if (req.method === "HEAD") return new Response(null, { status: 206, headers: rangeHeaders });
      return new Response(file.slice(range.start, range.end + 1), { status: 206, headers: rangeHeaders });
    }
    const fullHeaders = { ...headers, "Content-Length": String(entry.size), ...downloadLengthHeader(download, entry.size) };
    if (req.method === "HEAD") return new Response(null, { status: 200, headers: fullHeaders });
    return new Response(file, { headers: fullHeaders });
  }

  async function servePdfInfo(id: string, req: Request): Promise<Response> {
    const entry = registry.resolve(id);
    if (!entry || entry.mime !== "application/pdf") return fail(404, "not_found", "unknown pdf media id");
    const info = await pdfRenderer.getInfo(entry.realPath);
    const body = JSON.stringify(info);
    const headers: Record<string, string> = {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, max-age=300",
      "Content-Length": String(Buffer.byteLength(body)),
      ...SECURITY_HEADERS,
    };
    if (req.method === "HEAD") return new Response(null, { status: 200, headers });
    return new Response(body, { status: 200, headers });
  }

  async function servePdfPage(id: string, pageParam: string, url: URL, req: Request): Promise<Response> {
    const entry = registry.resolve(id);
    if (!entry || entry.mime !== "application/pdf") return fail(404, "not_found", "unknown pdf media id");
    if (!/^[1-9]\d*$/.test(pageParam)) return fail(404, "not_found", "invalid pdf page number");
    const page = Number(pageParam);
    const variant = url.searchParams.get("thumb") === "1" ? "thumb" : "full";
    const res = await pdfRenderer.renderPage(entry.realPath, page, variant);
    if (!res.ok) {
      return fail(res.status, res.code, res.message);
    }
    const headers: Record<string, string> = {
      "Content-Type": "image/png",
      "Cache-Control": "private, max-age=600",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Disposition": "inline",
      "Content-Length": String(res.png.byteLength),
      ...SECURITY_HEADERS,
    };
    if (req.method === "HEAD") return new Response(null, { status: 200, headers });
    return new Response(res.png, { status: 200, headers });
  }

  async function queue(backend: RunMode, reuse: boolean): Promise<Response> {
    const mode: RunMode = "live";
    if (backend === "live" && !liveEnabled) return fail(403, "live_disabled", "LIVE mode is disabled on this server (SWIPEDUCK_LIVE=0)");
    // 502 only when a source failed and no other source has a card (ProviderRegistry.fetchQueue).
    const q = await providerRegistry.fetchQueue("/api/queue", { reuse });
    await backfillFromTerms(
      backend,
      q.cards.flatMap((c) => c.layers.terms),
    );
    const entries = entriesFor(backend);
    // Copies: the adapter's cache (used to build messages) keeps the bot's own terms.
    const cards = q.cards.map((c) => annotateTerms(structuredClone(c), entries));
    const bots = avatars.decorate(backend === "sandbox" ? withChats(withDeskStatus(q.bots)) : await withExternalAgents(q.bots));
    const botAvatars = avatars.infoMap([...bots.map((b) => b.name), ...cards.map((c) => c.botName)]);
    const fetchedAt = opts.agentActivityNow ? Math.floor(agentActivityNow()) : Date.now();
    const body: QueueResponse =
      backend === "sandbox"
        ? { mode, demoMode: true, cards, bots, botAvatars, railPrefs: railPrefs.get(), fetchedAt, errors: [] }
        : { mode, cards, bots, botAvatars, railPrefs: railPrefs.get(), fetchedAt, errors: q.errors, awaitingBot: q.awaitingBot };
    return json(body);
  }

  function requireInbox(): GenericInbox {
    if (!inbox) throw new DispatchError("inbox_disabled", inboxError ? "the inbox is unavailable on this server" : "the inbox provider is off (SWIPEDUCK_PROVIDERS)", 403);
    return inbox;
  }

  /** Lexicon as the API shows it: display path (`~/…`), never an absolute home path. */
  const lexiconBody = (lex: Lexicon): LexiconResponse => ({ ok: true, mode: "live", persistent: lex.persistent, path: lex.path ? formatDisplayPath(lex.path, home) : null, entries: lex.entries() });

  function requireScope(principal: InboxPrincipal, ...allowedScopes: AgentTokenScope[]): void {
    if (principal.kind !== "agent_token") return;
    if (!allowedScopes.some((s) => principal.scopes.has(s))) {
      throw new DispatchError("insufficient_scope", `token lacks required scope (${allowedScopes.join(" or ")})`, 403);
    }
  }

  /** 404 / 403 when a per-agent token asks for a file that is not its own; null when it may have it. */
  function refuseForeignAttachment(attId: string, principal: InboxPrincipal): Response | null {
    if (principal.kind !== "agent_token") return null;
    if (!commentAttachments?.resolve(attId)) return fail(404, "not_found", "unknown attachment id");
    if (inboxChats?.mayReadAttachment(attId, principal.agentKey)) return null;
    return fail(403, "agent_mismatch", "attachment does not belong to authenticated agent");
  }

  function withPrincipalHeaders(res: Response, principal: InboxPrincipal | null): Response {
    if (!principal?.viaGracePeriod) return res;
    const headers = new Headers(res.headers);
    headers.set(TOKEN_DEPRECATED_HEADER, "grace");
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }

  /** `/api/inbox/*` (already past authenticateInboxRequest). */
  async function inboxRoute(req: Request, url: URL, server: ServerHandle | undefined, principal: InboxPrincipal): Promise<Response> {
    const path = url.pathname;
    const method = req.method.toUpperCase();
    const isAgentToken = principal.kind === "agent_token";
    if (isAgentToken) {
      const access = inboxRouteAccess(path);
      if (!access) return fail(404, "not_found", "unknown inbox route");
      requireScope(principal, ...access.scopes);
      if (!Object.hasOwn(access.methods, method)) {
        return fail(405, "method", "method not allowed", { Allow: Object.keys(access.methods).join(", ") });
      }
    }
    if (path === "/api/inbox/lexicon" && method === "POST") {
      const obj = await readJson<Record<string, unknown>>(req);
      if (Object.keys(obj).some((key) => !["word", "note", "source"].includes(key))) {
        throw new DispatchError("bad_body", "body may contain only word, note, and optional source");
      }
      const lex = lexiconFor(demoMode ? "sandbox" : "live");
      const { word, note } = obj;
      let { source } = obj;
      if (isAgentToken && typeof source === "string") {
        // The source is shown to the owner as who brought the word: `<name>` or `<name>#<card>`. A
        // per-agent token can only sign as itself (a malformed source is still refused as before).
        validateAddWordInput({ word, note, source });
        if (normalizeAgentKey(source.replace(/#\d+\s*$/, "")) !== principal.agentKey) source = undefined;
      }
      const defaultSource = isAgentToken ? principal.agent : inboxDefaultAgent;
      const result = await lex.addWord({ word, note, source }, defaultSource);
      if (result.added) {
        const { persistent, path, entries } = lexiconBody(lex);
        return json({
          ok: true, ...result, persistent, path,
          unknown: entries.filter((e) => !e.known).map((e) => e.word),
          known: entries.filter((e) => e.known).map((e) => e.word),
          entries,
        }, 201);
      }
      const conflict = result.status === "already_exists_pending"
        ? {
            error: "word already exists in unknown with a pending note; use fill_lexicon_note (PATCH /api/inbox/lexicon) instead",
            hint: "Use fill_lexicon_note (PATCH /api/inbox/lexicon) to fill the pending explanation.",
          }
        : result.status === "already_exists_with_note"
          ? { error: "word already exists in unknown with an explanation (existing notes are never overwritten)" }
          : { error: "word is already marked as known by the owner (never demoted)" };
      return json({
        ok: false,
        code: "already_exists",
        status: result.status,
        ...conflict,
        entry: result.entry,
      }, 409);
    }

    const box = requireInbox();
    if (path === "/api/inbox/health") {
      if (method !== "GET") return fail(405, "method", "method not allowed", { Allow: "GET" });
      const nowMs = Math.floor(agentActivityNow());
      const allAgents = agentActivity.snapshot(nowMs, activityFallbacks());
      const scopedAgents = isAgentToken
        ? allAgents.filter((entry) => normalizeAgentKey(entry.agent) === principal.agentKey)
        : allAgents;
      const healthBody: InboxHealthResponse = {
        ok: true,
        version: VERSION,
        inboxPending: isAgentToken ? box.pendingCountForAgent(principal.agentKey) : box.pendingCount,
        serverTime: nowMs,
        activeThresholdMs: agentActivity.activeWindowMs,
        webhooks: { configured: 0, failing: 0 },
        agents: scopedAgents,
        ...(isAgentToken ? { authenticatedAgent: principal.agent } : {}),
      };
      return json(healthBody);
    }
    if (path === "/api/inbox/metrics") {
      if (method !== "GET") return fail(405, "method", "method not allowed", { Allow: "GET" });
      const rawWindow = url.searchParams.get("window") ?? "7d";
      if (!(METRICS_WINDOWS as readonly string[]).includes(rawWindow)) {
        return fail(400, "bad_window", `window must be one of ${METRICS_WINDOWS.join(", ")}`);
      }
      const agentFilter = url.searchParams.get("agent");
      if (isAgentToken && agentFilter?.trim() && normalizeAgentKey(agentFilter) !== principal.agentKey) {
        return fail(403, "agent_mismatch", "agent filter does not match authenticated token");
      }
      return json(metrics.summarize({ window: rawWindow as MetricsWindow, agent: isAgentToken ? principal.agent : agentFilter }));
    }
    if (path === "/api/inbox/chat") {
      if (method !== "POST") return fail(405, "method", "method not allowed");
      const raw = await readJson<Record<string, unknown>>(req);
      if (raw.action === "react" && raw.resolveTarget === true) {
        const agent = agentChat.inbox!.resolveChatAgent(raw.agent, {
          authenticatedAgent: isAgentToken ? principal.agent : null, strictAgentBinding: agentTokens.isStrictAgentBinding(),
        });
        const result = await agentChat.reactFromTool(agent, raw);
        chatUnreadChanged("inbox_reply");
        return json(result);
      }
      const result = await agentChat.inbox!.handleAsync(raw, {
        signal: req.signal,
        onWait: (ms) => server?.timeout?.(req, Math.ceil(ms / 1000) + 5),
        authenticatedAgent: isAgentToken ? principal.agent : null,
        strictAgentBinding: agentTokens.isStrictAgentBinding(),
      });
      if (!req.signal.aborted && raw.action === "poll") {
        const touchAgent = isAgentToken ? principal.agent : typeof raw.agent === "string" ? raw.agent : null;
        if (touchAgent) agentActivity.touch(touchAgent);
      }
      if (raw.action === "reply" || raw.action === "react") chatUnreadChanged("inbox_reply");
      return json(result);
    }
    if (path === "/api/inbox/attachment") {
      if (method !== "POST") return fail(405, "method", "method not allowed");
      if (demoMode || !liveEnabled || !chatAttachments) return fail(403, "live_disabled", "agent messaging is disabled");
      return await handleAttachmentUpload(req, chatAttachments, "/api/agent/attachment", {
        ownerAgentKey: isAgentToken ? principal.agentKey : null,
      });
    }
    if (path === "/api/inbox/lexicon/sync-status") {
      if (method !== "GET") return fail(405, "method", "method not allowed", { Allow: "GET" });
      return json(lexiconSync.getStatus());
    }
    if (path === "/api/inbox/clarify-events") {
      if (method !== "GET") return fail(405, "method", "method not allowed", { Allow: "GET" });
      const status = url.searchParams.get("status") ?? undefined;
      const reason = url.searchParams.get("reason") ?? undefined;
      const limit = Number(url.searchParams.get("limit") || 50);
      if (status !== undefined && !isCaptureStatus(status)) return fail(400, "bad_status", "invalid event status");
      if (reason !== undefined && !CLARIFY_KNOWN_IDS.some((r) => r === reason)) return fail(400, "bad_reason", "invalid event reason");
      try {
        return json(captures.list({ status, reason, limit, agentKey: isAgentToken ? principal.agentKey : undefined }));
      } catch {
        return fail(500, "capture_unavailable", "cannot read clarify events");
      }
    }
    const captureId = path.match(/^\/api\/inbox\/clarify-events\/([^/]+)$/)?.[1];
    if (captureId) {
      if (method !== "PATCH") return fail(405, "method", "method not allowed", { Allow: "PATCH" });
      const { status, promotedRecordPath } = await readJson<Record<string, unknown>>(req);
      if (!isCaptureStatus(status)) return fail(400, "bad_status", "invalid event status");
      if (promotedRecordPath !== undefined && !validRecordPath(promotedRecordPath)) return fail(400, "bad_path", "invalid record path");
      try {
        // Another agent's record answers exactly like an id that does not exist.
        const event = await captures.update(captureId, status, promotedRecordPath, isAgentToken ? principal.agentKey : undefined);
        return event ? json({ ok: true, event }) : fail(404, "not_found", "clarify event not found");
      } catch {
        return fail(500, "capture_unavailable", "cannot update clarify events");
      }
    }
    if (path === "/api/inbox/lexicon") {
      if (method === "GET") {
        const lex = lexiconFor(demoMode ? "sandbox" : "live");
        const body = lexiconBody(lex);
        return json({ ok: true, persistent: body.persistent, path: body.path, unknown: body.entries.filter((e) => !e.known).map((e) => e.word), known: body.entries.filter((e) => e.known).map((e) => e.word), entries: body.entries });
      }
      if (method === "PATCH") {
        const raw = await readJson<unknown>(req);
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new DispatchError("bad_body", "body must be a JSON object");
        const obj = raw as Record<string, unknown>;
        let items: Array<{ word: string; note: string }>;
        if ("notes" in obj) {
          if (!Array.isArray(obj.notes) || obj.notes.length === 0) throw new DispatchError("bad_notes", "notes must be a non-empty array of { word, note }");
          if (obj.notes.length > 50) throw new DispatchError("too_many_notes", "notes must contain at most 50 items");
          items = obj.notes.map((entry, i) => {
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new DispatchError("bad_notes", `notes[${i}] must be an object`);
            const rec = entry as Record<string, unknown>;
            if (typeof rec.word !== "string") throw new DispatchError("bad_word", `notes[${i}].word must be a string`);
            if (typeof rec.note !== "string") throw new DispatchError("bad_note", `notes[${i}].note must be a string`);
            return { word: rec.word, note: rec.note };
          });
        } else if ("word" in obj || "note" in obj) {
          if (typeof obj.word !== "string" || !cleanWord(obj.word)) throw new DispatchError("bad_word", "word must be a non-empty string");
          if (typeof obj.note !== "string") throw new DispatchError("bad_note", "note must be a string");
          const cleaned = cleanNote(obj.note);
          if (!cleaned || isPendingNote(cleaned)) throw new DispatchError("bad_note", "note must be a non-empty plain explanation (not a pending placeholder)");
          items = [{ word: obj.word, note: obj.note }];
        } else {
          throw new DispatchError("bad_body", "provide { word, note } or { notes: [{ word, note }] }");
        }
        const lex = lexiconFor(demoMode ? "sandbox" : "live");
        const { updated, skipped } = await lex.backfillNotes(items);
        const body = lexiconBody(lex);
        return json({
          ok: true,
          updated,
          skipped,
          persistent: body.persistent,
          path: body.path,
          unknown: body.entries.filter((e) => !e.known).map((e) => e.word),
          known: body.entries.filter((e) => e.known).map((e) => e.word),
          entries: body.entries,
        });
      }
      return fail(405, "method", "method not allowed", { Allow: "GET, POST, PATCH" });
    }
    if (path === "/api/inbox/asks") {
      if (method === "POST") {
        const rawBody = await readJson<Record<string, unknown>>(req);
        let effectiveBody: Record<string, unknown> = rawBody;
        const extraWarnings: string[] = [];
        if (isAgentToken) {
          const rawAgent = rawBody.agent;
          if (rawAgent !== undefined && rawAgent !== null && !(typeof rawAgent === "string" && rawAgent.trim() === "")) {
            if (typeof rawAgent === "string" && normalizeAgentKey(rawAgent) !== principal.agentKey) {
              if (agentTokens.isStrictAgentBinding()) {
                return fail(403, "agent_mismatch", "ask agent does not match authenticated token");
              }
              effectiveBody = { ...rawBody, agent: principal.agent };
              extraWarnings.push("agent was overridden to match the authenticated agent token");
            } else if (typeof rawAgent === "string") {
              effectiveBody = { ...rawBody, agent: principal.agent };
            }
          }
        }
        // Permission requests from the CLI hook are not questions about a choice: they are never held back.
        const approval = req.headers.get("x-swipedeck-ask-kind") === "approval";
        let created;
        let normalizedForMetrics: NormalizedAsk | null = null;
        let gateOutcome: "pass" | "rejected" | "notice" | "skipped" = approval ? "skipped" : "pass";
        const optionCharsOf = (n: NormalizedAsk): number => {
          let total = 0;
          for (const q of n.questions) {
            for (const o of q.options ?? []) {
              total += (o.label?.length ?? 0) + (o.detail?.length ?? 0) + (o.effect?.length ?? 0) + (o.change?.length ?? 0) + (o.pros?.length ?? 0) + (o.cons?.length ?? 0) + (o.effort?.length ?? 0);
            }
          }
          return total;
        };
        const cardCharsOf = (n: NormalizedAsk): number =>
          n.title.length + n.context.length + n.doneMeans.length + n.questions.reduce((s, q) => s + (q.prompt?.length ?? 0), 0) + optionCharsOf(n);
        try {
          created = box.create(effectiveBody, isAgentToken ? principal.agent : inboxDefaultAgent, false, (normalized) => {
            normalizedForMetrics = normalized;
            if (approval) return undefined;
            const input = inboxGateInput(normalized);
            const verdict = questionGate.checkInbox({ agent: normalized.agent, session: normalized.session, input });
            if (verdict.action === "reject") {
              gateOutcome = "rejected";
              throw new QuestionGateError(verdict.findings, input.questions);
            }
            if (verdict.notice?.length) gateOutcome = "notice";
            return verdict.notice;
          }, isAgentToken ? principal.agentKey : undefined);
        } catch (e) {
          if (!(e instanceof QuestionGateError)) throw e;
          if (normalizedForMetrics) {
            metrics.recordCardCreated({
              source: "inbox",
              agent: (normalizedForMetrics as NormalizedAsk).agent,
              cardChars: cardCharsOf(normalizedForMetrics as NormalizedAsk),
              optionChars: optionCharsOf(normalizedForMetrics as NormalizedAsk),
              gateOutcome: "rejected",
            });
          }
          return json({ ok: false, code: e.code, error: e.message, gate: e.gate }, e.status);
        }
        const { ask, warnings: baseWarnings, deduplicated } = created;
        const warnings = extraWarnings.length ? [...extraWarnings, ...baseWarnings] : baseWarnings;
        agentActivity.touch(isAgentToken ? principal.agent : ask.agent);
        if (deduplicated) {
          log(`[inbox] deduplicated ask #${ask.itemNumber} (${ask.status}) from ${sanitizeLogValue(ask.agent)}`);
          return json({ ok: true, id: ask.id, cardId: ask.cardId, itemNumber: ask.itemNumber, ask, warnings, deduplicated: true }, 200);
        }
        if (normalizedForMetrics) {
          metrics.recordCardCreated({
            source: "inbox",
            agent: ask.agent,
            cardChars: cardCharsOf(normalizedForMetrics),
            optionChars: optionCharsOf(normalizedForMetrics),
            gateOutcome,
          });
        }
        const card = box.card(ask.id);
        if (card) await backfillFromTerms(demoMode ? "sandbox" : "live", card.layers.terms);
        log(`[inbox] ask #${ask.itemNumber} from ${sanitizeLogValue(ask.agent)}${warnings.length ? ` (${warnings.length} warning(s))` : ""}`);
        return json({ ok: true, id: ask.id, cardId: ask.cardId, itemNumber: ask.itemNumber, ask, warnings }, 201);
      }
      if (method === "GET") {
        const status = url.searchParams.get("status") ?? "pending";
        if (!(INBOX_LIST_STATUSES as readonly string[]).includes(status)) {
          throw new DispatchError("bad_status", "status must be pending, answered, cancelled, or all");
        }
        const session = url.searchParams.get("session") ?? undefined;
        const agent = url.searchParams.get("agent") ?? undefined;
        const limit = parseInboxListLimit(url.searchParams.get("limit"));
        const orderParam = url.searchParams.get("order");
        if (orderParam !== null && orderParam !== "newest" && orderParam !== "oldest") {
          throw new DispatchError("bad_order", "order must be newest or oldest");
        }
        const view = parseInboxView(url.searchParams.get("view"));
        const fields = parseInboxFields(url.searchParams.get("fields"));
        const order = orderParam ?? "newest";
        if (isAgentToken && agent && agent.trim() !== "" && normalizeAgentKey(agent) !== principal.agentKey) {
          return fail(403, "agent_mismatch", "agent filter does not match authenticated token");
        }
        // A per-agent token is always scoped to its own agent, with or without `?agent=`.
        const scopedAgent = isAgentToken ? principal.agent : agent;
        const rawAsks = box.query({
          status: status as InboxListStatus,
          session,
          ...(isAgentToken ? { exactAgent: principal.agentKey } : { agent }),
          limit,
          order,
        });
        const exposesResolution = !fields || fields.some((f) => RESOLUTION_EXPOSING_FIELDS.has(f));
        const trimmedAgent = typeof scopedAgent === "string" ? scopedAgent.trim() : "";
        const normAgent = normalizeAgentKey(scopedAgent ?? "");
        const exactAsks = normAgent ? rawAsks.filter((a) => normalizeAgentKey(a.agent) === normAgent) : [];
        const exactAgent = exactAsks[0]?.agent;
        // Only stamp readBackAt when the caller explicitly scoped to an agent AND requested resolution/answer data.
        const readBackIds = exposesResolution ? exactAsks.filter((a) => a.status !== "pending").map((a) => a.id) : [];
        const readBack =
          readBackIds.length > 0
            ? box.markReadBack(readBackIds, metricsNow())
            : { newlyRead: 0, newlyReadRecordOnly: 0, newlyReadAsks: [] as InboxAskView[] };
        const refreshed = new Map(readBack.newlyReadAsks.map((a) => [a.id, a]));
        const asks = rawAsks.map((a) => projectInboxAsk(refreshed.get(a.id) ?? a, { view, fields }));
        if (isAgentToken) {
          agentActivity.touch(principal.agent);
        } else if (trimmedAgent) {
          if (exactAgent) agentActivity.touch(exactAgent);
          else if (rawAsks.length === 0 && isValidBotName(trimmedAgent)) agentActivity.touch(trimmedAgent);
        }
        const listText = url.searchParams.get("includeListText") === "1" ? conciseListText(rawAsks) : undefined;
        const payloadText = JSON.stringify({ ok: true, asks, listText });
        const responseBytes = Buffer.byteLength(payloadText, "utf8");
        const pollAgent = exactAgent || trimmedAgent || rawAsks[0]?.agent || "Agent";
        metrics.recordInboxPoll({
          agent: pollAgent,
          tool: "list_asks",
          hit: rawAsks.some((a) => a.status !== "pending"),
          responseBytes,
          readBackRecordOnly: readBack.newlyReadRecordOnly,
        });
        if (readBack.newlyReadAsks.length > 0) {
          const nowMs = metricsNow();
          const answeredAts = readBack.newlyReadAsks
            .map((ra) => ra.resolution?.answeredAt)
            .filter((t): t is number => typeof t === "number" && Number.isFinite(t));
          const firstAnsweredAt = answeredAts.length > 0 ? Math.min(...answeredAts) : nowMs;
          metrics.recordDeliveryDispatched({
            targetKind: "poll_read",
            agent: readBack.newlyReadAsks[0]!.agent,
            batchSize: readBack.newlyReadAsks.length,
            payloadBytes: responseBytes,
            firstAnsweredAt,
            deliveryLatencyMs: Math.max(0, nowMs - firstAnsweredAt),
            wakeTriggered: readBack.newlyReadAsks.some((ra) => (ra.resolution?.handling ?? "action_required") === "action_required"),
          });
        }
        return jsonText(payloadText);
      }
      return fail(405, "method", "method not allowed");
    }
    if (path.startsWith("/api/inbox/attachments/")) {
      if (method !== "GET" && method !== "HEAD") return fail(405, "method", "method not allowed", { Allow: "GET, HEAD" });
      if (!commentAttachments) return fail(404, "not_found", "unknown attachment id");
      const attId = path.slice("/api/inbox/attachments/".length);
      const refused = refuseForeignAttachment(attId, principal);
      if (refused) return refused;
      return serveChatAttachment(attId, req, commentAttachments, { cacheControl: "no-store" });
    }
    const m = /^\/api\/inbox\/asks\/([^/]+)(\/wait)?$/.exec(path);
    if (!m) return fail(404, "not_found", "unknown inbox route");
    const id = m[1]!;
    if (m[2]) {
      if (method !== "GET") return fail(405, "method", "method not allowed");
      const timeoutMs = parseWaitTimeout(url.searchParams.get("timeoutMs"));
      const view = parseInboxView(url.searchParams.get("view"));
      const fields = parseInboxFields(url.searchParams.get("fields"));
      // Bun closes idle connections after 10 s by default; give this long-poll its own bounded window.
      server?.timeout?.(req, Math.ceil(timeoutMs / 1000) + 5);
      const existing = box.get(id);
      if (isAgentToken) {
        if (!existing) return fail(404, "not_found", "unknown ask id");
        if (normalizeAgentKey(existing.agent) !== principal.agentKey) {
          return fail(403, "agent_mismatch", "ask does not belong to authenticated agent");
        }
        agentActivity.touch(principal.agent);
      } else if (existing) {
        agentActivity.touch(existing.agent);
      }
      const r = await box.waitForResolution(id, timeoutMs, req.signal);
      if (!r) return fail(404, "not_found", "unknown ask id");
      if (!req.signal.aborted) {
        agentActivity.touch(isAgentToken ? principal.agent : r.ask.agent);
        let fullAsk: InboxAskView = r.ask;
        const exposesResolution = !fields || fields.some((f) => RESOLUTION_EXPOSING_FIELDS.has(f));
        let readBack = { newlyRead: 0, newlyReadRecordOnly: 0, newlyReadAsks: [] as InboxAskView[] };
        if (fullAsk.status !== "pending" && exposesResolution) {
          readBack = box.markReadBack([id], metricsNow());
          fullAsk = readBack.newlyReadAsks[0] ?? box.get(id) ?? fullAsk;
        }
        const projected = projectInboxAsk(fullAsk, { view, fields });
        const payloadText = JSON.stringify({ ok: true, status: r.status, ask: projected });
        const responseBytes = Buffer.byteLength(payloadText, "utf8");
        metrics.recordInboxPoll({
          agent: fullAsk.agent,
          tool: "get_answer",
          hit: r.status !== "pending",
          responseBytes,
          readBackRecordOnly: readBack.newlyReadRecordOnly,
        });
        if (readBack.newlyRead > 0 && fullAsk.resolution) {
          const nowMs = metricsNow();
          metrics.recordDeliveryDispatched({
            targetKind: "poll_read",
            agent: fullAsk.agent,
            batchSize: 1,
            payloadBytes: responseBytes,
            firstAnsweredAt: fullAsk.resolution.answeredAt,
            deliveryLatencyMs: Math.max(0, nowMs - fullAsk.resolution.answeredAt),
            wakeTriggered: (fullAsk.resolution.handling ?? "action_required") === "action_required",
          });
        }
        return jsonText(payloadText);
      }
      return json(r);
    }
    if (method === "GET") {
      const view = parseInboxView(url.searchParams.get("view"));
      const fields = parseInboxFields(url.searchParams.get("fields"));
      let ask = box.get(id);
      if (!ask) return fail(404, "not_found", "unknown ask id");
      if (isAgentToken && normalizeAgentKey(ask.agent) !== principal.agentKey) {
        return fail(403, "agent_mismatch", "ask does not belong to authenticated agent");
      }
      agentActivity.touch(isAgentToken ? principal.agent : ask.agent);
      const exposesResolution = !fields || fields.some((f) => RESOLUTION_EXPOSING_FIELDS.has(f));
      let readBack = { newlyRead: 0, newlyReadRecordOnly: 0, newlyReadAsks: [] as InboxAskView[] };
      if (ask.status !== "pending" && exposesResolution) {
        readBack = box.markReadBack([id], metricsNow());
        ask = readBack.newlyReadAsks[0] ?? box.get(id) ?? ask;
      }
      const projected = projectInboxAsk(ask, { view, fields });
      const payloadText = JSON.stringify({ ok: true, status: ask.status, ask: projected });
      const responseBytes = Buffer.byteLength(payloadText, "utf8");
      metrics.recordInboxPoll({
        agent: ask.agent,
        tool: "get_answer",
        hit: ask.status !== "pending",
        responseBytes,
        readBackRecordOnly: readBack.newlyReadRecordOnly,
      });
      if (readBack.newlyRead > 0 && ask.resolution) {
        const nowMs = metricsNow();
        metrics.recordDeliveryDispatched({
          targetKind: "poll_read",
          agent: ask.agent,
          batchSize: 1,
          payloadBytes: responseBytes,
          firstAnsweredAt: ask.resolution.answeredAt,
          deliveryLatencyMs: Math.max(0, nowMs - ask.resolution.answeredAt),
          wakeTriggered: (ask.resolution.handling ?? "action_required") === "action_required",
        });
      }
      return jsonText(payloadText);
    }
    if (method === "DELETE") {
      const reason = url.searchParams.get("reason");
      if (reason !== null && reason !== "expired") return fail(400, "bad_reason", 'reason must be "expired" (or omitted)');
      const existing = box.get(id);
      if (!existing) return fail(404, "not_found", "unknown ask id");
      if (isAgentToken && normalizeAgentKey(existing.agent) !== principal.agentKey) {
        return fail(403, "agent_mismatch", "ask does not belong to authenticated agent");
      }
      const ask = box.cancel(id, reason === "expired" ? { reason: "expired" } : {});
      if (!ask) return fail(404, "not_found", "unknown ask id");
      agentActivity.touch(isAgentToken ? principal.agent : ask.agent);
      log(`[inbox] cancel #${ask.itemNumber} -> ${ask.status}`);
      return json({ ok: true, ask });
    }
    return fail(405, "method", "method not allowed");
  }

  async function route(req: Request, server?: ServerHandle, principal: InboxPrincipal | null = null): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method.toUpperCase();

    if (isInboxPath(path)) return withPrincipalHeaders(await inboxRoute(req, url, server, principal!), principal);
    if (isMcpPath(path)) {
      if (!inbox) throw new DispatchError("inbox_disabled", "the inbox is not enabled on this server", 403);
      const isAgentToken = principal?.kind === "agent_token";
      const mcpRes = await handleMcpHttp(
        req,
        {
          appFetch: (r) => fetch(r),
          authorization: req.headers.get("authorization"),
          inboxToken: () => (principal?.kind === "legacy_shared" ? inboxToken || null : null),
          version: VERSION,
          agentName: isAgentToken ? principal.agent : inboxDefaultAgent,
          maxBodyBytes: MAX_BODY_BYTES,
          headers: SECURITY_HEADERS,
          log,
          maxRpcWaitSeconds: opts.mcpMaxWaitSeconds,
        },
        server,
      );
      return withPrincipalHeaders(mcpRes, principal);
    }
    if (path.startsWith("/api/")) {
      if (method === "GET" && path === "/api/health") {
        return json({
          ok: selfTest.ok,
          version: VERSION,
          // Client bundle hash this server serves: a PWA running an older bundle reloads itself.
          assetVersion,
          selfTest,
          liveEnabled,
          demoMode,
          media: registry.size,
          sandboxDispatches: sandboxLog.length,
          // Non-secret: which sources run and how many inbox asks wait. Never the inbox token.
          providers: { orca: providers.orca, inbox: inbox !== null },
          inboxPending: inbox?.pendingCount ?? 0,
          ...(webPush ? { webPushKey: webPush.publicKey } : {}),
        });
      }
      if (method === "POST" && path === "/api/web-push") {
        if (!webPush) return fail(404, "push_disabled", "Web Push is not configured");
        // Same browser guard as all UI writes, plus: the page must be a secure context the push
        // service accepts — an allowlisted HTTPS origin, or plain http on loopback (a desktop browser
        // on the server itself). Not Host equality: a private reverse proxy may rewrite Host (e.g. to
        // 127.0.0.1:port) and reach this loopback server over HTTP.
        if (!isPushOrigin(req.headers.get("origin"))) {
          return fail(403, "push_origin", "Web Push needs an allowed HTTPS (or loopback) origin");
        }
        const body = await readJson<Record<string, unknown>>(req);
        // v2: { enabled, key, subscription: { endpoint, keys: { p256dh, auth } }, kinds?, platform? }
        // v1 (first iPhone release, still served from cached pages): { enabled, key, endpoint }
        const sub = body.subscription && typeof body.subscription === "object" && !Array.isArray(body.subscription)
          ? (body.subscription as Record<string, unknown>)
          : null;
        const endpoint = sub ? sub.endpoint : body.endpoint;
        if (typeof body.enabled !== "boolean" || !isPushEndpoint(endpoint))
          return fail(400, "invalid_subscription", "Expected a Web Push subscription");
        if (!body.enabled) {
          try {
            webPush.unregister(endpoint);
          } catch {
            return fail(503, "push_store", "Could not update the Web Push subscription");
          }
          return json({ ok: true });
        }
        if (body.key !== webPush.publicKey)
          return fail(409, "push_key_changed", "Reload and enable notifications again");
        const keys = sub ? parsePushKeys(sub.keys) : undefined;
        if (keys === null) return fail(400, "invalid_subscription", "Expected the subscription keys (p256dh, auth)");
        const kinds = body.kinds === undefined ? undefined : parseKinds(body.kinds);
        if (kinds === null) return fail(400, "invalid_subscription", "Unknown notification kinds");
        const platform = PUSH_PLATFORMS.includes(body.platform as PushPlatform) ? (body.platform as PushPlatform) : undefined;
        try {
          const saved = webPush.register({ endpoint, keys, kinds, platform });
          return json({ ok: true, id: saved.id, stale: saved.stale });
        } catch (e) {
          if (e instanceof PushDeviceLimitError)
            return fail(409, "too_many_devices", "Too many devices receive notifications; turn one off first");
          return fail(503, "push_store", "Could not update the Web Push subscription");
        }
      }
      if (path === "/api/notify/settings") {
        // Guarded by guardBrowserAdminRequest in fetch() for all methods (GET and PUT).
        if (method === "GET") return json({ ok: true, settings: notifySettings.get() });
        if (method === "PUT") {
          if (!liveEnabled && !demoMode) return fail(403, "live_disabled", "LIVE mode is disabled");
          const body = await readJson<unknown>(req, false, NOTIFY_SETTINGS_MAX_BYTES);
          const saved = notifySettings.update(body);
          notifyHub?.onSettingsChanged();
          return json({ ok: true, settings: saved });
        }
        return fail(405, "method", "method not allowed", { Allow: "GET, PUT" });
      }
      if (path === "/api/agent-tokens" || path.startsWith("/api/agent-tokens/")) {
        // Guarded by guardBrowserAdminRequest in fetch() for all methods (GET/POST/PUT/DELETE).
        if (demoMode || !liveEnabled) {
          return fail(403, "live_disabled", "Per-agent token management is disabled in demo or non-LIVE mode");
        }
        if (path === "/api/agent-tokens") {
          if (method === "GET") {
            const nowMs = Math.floor((opts.agentTokensNow ?? Date.now)());
            return json({
              ok: true,
              tokens: agentTokens.list(nowMs),
              policy: agentTokens.getPolicy(),
              legacyConfigured: inboxToken.length >= 32,
              legacyForcedByEnv: agentTokens.legacyForcedByEnv,
              legacyDisabledByEnv: agentTokens.legacyDisabledByEnv,
              readOnly: agentTokens.readOnly,
              corrupt: agentTokens.corrupt,
              serverTime: nowMs,
            });
          }
          if (method === "POST") {
            const body = await readJson<Record<string, unknown>>(req);
            const created = agentTokens.create({
              agent: body.agent,
              label: body.label,
              scopes: body.scopes,
              expiresInDays: body.expiresInDays,
            });
            return json({ ok: true, token: created.token, record: created.record }, 201);
          }
          return fail(405, "method", "method not allowed", { Allow: "GET, POST" });
        }
        if (path === "/api/agent-tokens/policy") {
          if (method !== "PUT") return fail(405, "method", "method not allowed", { Allow: "PUT" });
          const body = await readJson<Record<string, unknown>>(req);
          const policy = agentTokens.updatePolicy({
            allowLegacyShared: body.allowLegacyShared,
            strictAgentBinding: body.strictAgentBinding,
          });
          return json({ ok: true, policy });
        }
        const rotateMatch = /^\/api\/agent-tokens\/([^/]+)\/rotate$/.exec(path);
        if (rotateMatch) {
          if (method !== "POST") return fail(405, "method", "method not allowed", { Allow: "POST" });
          let input: RotateAgentTokenInput = {};
          const ct = (req.headers.get("content-type") ?? "").toLowerCase();
          if (ct.startsWith("application/json")) {
            const body = await readJson<Record<string, unknown>>(req, true);
            if (body) input = { graceHours: body.graceHours, expiresInDays: body.expiresInDays, expectedPrefix: body.expectedPrefix };
          } else {
            const buf = await req.arrayBuffer();
            if (buf.byteLength > 0) throw new DispatchError("content_type", "Content-Type must be application/json", 415);
          }
          const rotated = agentTokens.rotate(rotateMatch[1]!, input);
          return json({ ok: true, token: rotated.token, record: rotated.record }, 200);
        }
        const revokeMatch = /^\/api\/agent-tokens\/([^/]+)\/revoke$/.exec(path);
        if (revokeMatch) {
          if (method !== "POST") return fail(405, "method", "method not allowed", { Allow: "POST" });
          const record = agentTokens.revoke(revokeMatch[1]!);
          return json({ ok: true, record }, 200);
        }
        const deleteMatch = /^\/api\/agent-tokens\/([^/]+)$/.exec(path);
        if (deleteMatch) {
          if (method !== "DELETE") return fail(405, "method", "method not allowed", { Allow: "DELETE" });
          agentTokens.delete(deleteMatch[1]!);
          return json({ ok: true }, 200);
        }
        return fail(404, "not_found", "unknown agent token route");
      }
      if (path === "/api/notify/test") {
        if (method !== "POST") return fail(405, "method", "method not allowed", { Allow: "POST" });
        if (!webPush) return fail(404, "push_disabled", "Web Push is not configured");
        const body = await readJson<Record<string, unknown>>(req);
        if (!body || typeof body !== "object" || Array.isArray(body) || !isNotifyTargetId(body.id)) {
          return fail(400, "bad_device", "expected { id }");
        }
        // Only the caller's own device: the id is the one this browser received when it enrolled.
        if (!webPush.sendTest(body.id)) return fail(404, "unknown_device", "this device is not enrolled for notifications");
        return json({ ok: true });
      }
      if (method === "GET" && path === "/api/bots") {
        const backend = backendParam(url);
        if (backend === "sandbox") return json({ mode: "live", bots: avatars.decorate(SANDBOX_BOTS) });
        if (!liveEnabled) return fail(403, "live_disabled", "LIVE mode is disabled");
        const { bots } = await providerRegistry.fetchBots(path);
        return json({ mode: "live", bots: avatars.decorate(await withExternalAgents(bots)) });
      }
      if (path === "/api/question-gate") {
        if (method === "GET") return json({ ok: true, enabled: questionGate.enabled, stats: questionGate.stats() });
        if (method === "PUT") {
          if (!liveEnabled && !demoMode) return fail(403, "live_disabled", "LIVE mode is disabled");
          const body = await readJson<{ enabled?: unknown }>(req);
          if (typeof body.enabled !== "boolean") return fail(400, "bad_body", "enabled must be a boolean");
          questionGate.setEnabled(body.enabled);
          // Which questions are shown changed: nothing read before may answer the pages told below.
          adapter.forgetReads();
          events.publish({ type: "queue_changed", source: "question-gate", reason: "updated" });
          return json({ ok: true, enabled: questionGate.enabled, stats: questionGate.stats() });
        }
        return fail(405, "method", "method not allowed", { Allow: "GET, PUT" });
      }
      if (path === "/api/rail-prefs") {
        if (!liveEnabled && !demoMode) return fail(403, "live_disabled", "LIVE mode is disabled");
        if (method === "GET") return json({ ok: true, prefs: railPrefs.get() });
        if (method === "PUT") {
          const body = await readJson<unknown>(req, false, RAIL_PREFS_MAX_BYTES);
          const saved = railPrefs.set(body);
          invalidateChatCache();
          events.publish({ type: "queue_changed", source: "rail-prefs", reason: "updated" });
          return json({ ok: true, prefs: saved });
        }
        return fail(405, "method", "method not allowed", { Allow: "GET, PUT" });
      }
      if (path === "/api/quick-replies") {
        const reply = (value = quickRepliesReadOnly ? defaultQuickReplies() : quickReplies.get()) => json({ ok: true, quickReplies: value, readOnly: quickRepliesReadOnly });
        if (method === "GET") return reply();
        if (method === "PUT") {
          if (quickRepliesReadOnly) return fail(403, "read_only", "quick replies are not saved on this server");
          const saved = quickReplies.set(await readJson<unknown>(req, false, QUICK_REPLIES_MAX_BYTES));
          events.publish({ type: "quick_replies_changed", at: Date.now() });
          return reply(saved);
        }
        return fail(405, "method", "method not allowed", { Allow: "GET, PUT" });
      }
      if (path === "/api/rail-avatar") {
        if (!liveEnabled && !demoMode) return fail(403, "live_disabled", "LIVE mode is disabled");
        if (method !== "POST") return fail(405, "method", "method not allowed", { Allow: "POST" });
        const ct = req.headers.get("content-type") ?? "";
        if (!ct.toLowerCase().startsWith("multipart/form-data")) {
          return fail(415, "content_type", "Content-Type must be multipart/form-data");
        }
        let form: FormData;
        try {
          const bounded = await readBoundedBytes(req, RAIL_AVATAR_MAX_BYTES + 64 * 1024);
          form = await new Response(new Uint8Array(bounded), { headers: { "content-type": ct } }).formData();
        } catch (e) {
          if (e instanceof BodyTooLargeError) return fail(413, "too_large", "image exceeds maximum size (2 MiB)");
          return fail(400, "bad_body", "invalid multipart form data");
        }
        const rawAgent = form.get("agent");
        const rawFile = form.get("file");
        if (typeof rawAgent !== "string") return fail(400, "bad_agent", "agent is required");
        if (!rawFile || typeof rawFile === "string") return fail(400, "bad_image", "file is required");
        if (rawFile.size > RAIL_AVATAR_MAX_BYTES) {
          return fail(413, "too_large", "image exceeds maximum size (2 MiB)");
        }
        const bytes = new Uint8Array(await rawFile.arrayBuffer());
        const { avatarId, prefs } = railPrefs.setAvatar(rawAgent, bytes);
        invalidateChatCache();
        events.publish({ type: "queue_changed", source: "rail-prefs", reason: "avatar_updated" });
        return json({ ok: true, avatarId, avatarUrl: `/api/rail-avatar/${avatarId}`, prefs });
      }
      if (path === "/api/rail-avatar/delete") {
        if (!liveEnabled && !demoMode) return fail(403, "live_disabled", "LIVE mode is disabled");
        if (method !== "POST") return fail(405, "method", "method not allowed", { Allow: "POST" });
        const body = await readJson<{ agent?: unknown }>(req);
        if (typeof body.agent !== "string") return fail(400, "bad_agent", "agent must be a string");
        const prefs = railPrefs.deleteAvatar(body.agent);
        invalidateChatCache();
        events.publish({ type: "queue_changed", source: "rail-prefs", reason: "avatar_deleted" });
        return json({ ok: true, prefs });
      }
      if (path.startsWith("/api/rail-avatar/")) {
        if (!liveEnabled && !demoMode) return fail(403, "live_disabled", "LIVE mode is disabled");
        const seg = path.slice("/api/rail-avatar/".length);
        if (method === "DELETE") {
          let decoded = "";
          try {
            decoded = decodeURIComponent(seg);
          } catch {
            return fail(400, "bad_agent", "invalid agent name");
          }
          const prefs = railPrefs.deleteAvatar(decoded);
          invalidateChatCache();
          events.publish({ type: "queue_changed", source: "rail-prefs", reason: "avatar_deleted" });
          return json({ ok: true, prefs });
        }
        if (method !== "GET" && method !== "HEAD") return fail(405, "method", "method not allowed", { Allow: "GET, HEAD, DELETE" });
        if (!RAIL_AVATAR_ID_RE.test(seg)) return fail(400, "bad_avatar_id", "invalid avatar id");
        const avatar = railPrefs.readAvatar(seg);
        if (!avatar) return fail(404, "not_found", "unknown avatar id");
        const headers: Record<string, string> = {
          ...SECURITY_HEADERS,
          "Content-Type": avatar.mime,
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
          "Cache-Control": "private, max-age=31536000, immutable",
          "Content-Length": String(avatar.bytes.byteLength),
        };
        if (method === "HEAD") return new Response(null, { status: 200, headers });
        const bodyBytes = avatar.bytes.buffer.slice(avatar.bytes.byteOffset, avatar.bytes.byteOffset + avatar.bytes.byteLength) as ArrayBuffer;
        return new Response(bodyBytes, { status: 200, headers });
      }
      if (method === "GET" && path === "/api/events") {
        if (!liveEnabled && !demoMode) return fail(403, "live_disabled", "LIVE mode is disabled");
        const stream = events.open(req.signal);
        if (!stream) return fail(429, "too_many_streams", "too many live streams are open; close other SwipeDuck tabs");
        // The stream is idle between events (keepalive every 25 s): lift Bun's 10 s idle timeout.
        server?.timeout?.(req, 0);
        return new Response(stream, {
          headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no", ...SECURITY_HEADERS },
        });
      }
      if (path === "/api/outcome") {
        // What happened to an answer whose response was lost (same host / origin guard as every route).
        if (method !== "GET") return fail(405, "method", "method not allowed", { Allow: "GET" });
        return json(providerRegistry.outcome(url.searchParams.get("requestId") ?? ""));
      }
      if (path === "/api/notify/presence") {
        // An open page with a notification subscription says "I am on screen" (every 20 s while
        // visible, and on visibility change), so its device gets no OS notification meanwhile.
        if (method !== "POST") return fail(405, "method", "method not allowed", { Allow: "POST" });
        if (!notifyHub) return fail(404, "notify_disabled", "notifications are not configured on this server");
        const body = await readJson<Record<string, unknown>>(req);
        if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.visible !== "boolean" || !isNotifyTargetId(body.id)) {
          return fail(400, "bad_presence", "expected { id, visible }");
        }
        return json({ ok: true, tracked: notifyHub.setPresence(body.id, body.visible) });
      }
      if (path === "/api/agent/unread") {
        if (method !== "GET") return fail(405, "method", "method not allowed", { Allow: "GET" });
        if (demoMode) return json(EMPTY_CHAT_UNREAD);
        if (!liveEnabled) return fail(403, "live_disabled", "agent messaging is disabled");
        return json(await chatUnread.getUnread({ sync: url.searchParams.get("sync") !== "0" }));
      }
      if (path === "/api/agent/read") {
        if (method !== "POST") return fail(405, "method", "method not allowed", { Allow: "POST" });
        if (demoMode || !liveEnabled) return fail(403, "live_disabled", "agent messaging is disabled");
        return json(chatUnread.markRead(await readJson(req)));
      }
      if (path === "/api/agent/channel/delete") {
        if (method !== "POST") return fail(405, "method", "method not allowed", { Allow: "POST" });
        if (demoMode || !liveEnabled) return fail(403, "live_disabled", "agent messaging is disabled");
        const beforeSig = chatUnread.signature();
        const result = agentChat.deleteChannel(await readJson(req));
        if (chatUnread.signature() !== beforeSig) chatUnreadChanged("channel_deleted");
        return json(result);
      }
      if (path === "/api/agent/reaction") {
        if (method !== "POST") return fail(405, "method", "method not allowed");
        if (!demoMode && !liveEnabled) return fail(403, "live_disabled", "agent messaging is disabled");
        return json(await agentChat.react(await readJson(req), demoMode));
      }
      if (path === "/api/agent/thread" && demoMode && method === "POST") {
        const { agent, demoSession } = await readJson<Record<string, unknown>>(req);
        if (typeof agent !== "string" || !SANDBOX_BOTS.some(bot => bot.name === agent) ||
            typeof demoSession !== "string" || !REQUEST_ID_RE.test(demoSession)) {
          return fail(403, "live_disabled", "agent messaging is disabled");
        }
        return json(demoReactionRows(messageLog, agent, demoSession));
      }
      if (path === "/api/agent/thread" || path === "/api/agent/message") {
        if (method !== "POST") return fail(405, "method", "method not allowed");
        if (demoMode || !liveEnabled) return fail(403, "live_disabled", "agent messaging is disabled");
        const body = await readJson<Record<string, unknown>>(req);
        if (path === "/api/agent/thread") {
          const beforeSig = chatUnread.signature();
          const thread = await agentChat.read(body);
          // A reply read while it is open is not unread, yet it still moves its bot up the rail.
          const viewing = !!thread.selected && body.markRead !== false;
          const marked = viewing && chatUnread.markChannelViewed(thread.selected!, thread.messages);
          // The line shows a link's words; the report is known by Orca's own preview behind it.
          if (viewing) {
            chatUnread.noteShownSaid(thread.agent, thread.selected!,
              agentChat.orcaSaidShown(thread.selected, thread.recent?.said, thread.recent?.at), thread.recent?.at);
          }
          if (!marked && chatUnread.signature() !== beforeSig) {
            chatUnreadChanged("sync");
          }
          const inboxAt = agentActivity.lastActiveAt(thread.agent) ?? activityFallbackMap().get(normalizeRailAgentKey(thread.agent));
          const at = latestActivityAt(inboxAt, adapter.lastOrcaActivity(thread.agent));
          if (at !== undefined) thread.lastActiveAt = at;
          return json(thread);
        }
        // The owner's own send moves its bot to the front of the rail on every open page.
        // A send whose outcome is unknown still left the owner's row in the ledger: tell the other
        // pages either way.
        const beforeSig = chatUnread.signature();
        try {
          return json(await agentChat.send(body));
        } finally {
          if (chatUnread.signature() !== beforeSig) chatUnreadChanged("send");
        }
      }
      if (path === "/api/agent/attachment") {
        if (method !== "POST") return fail(405, "method", "method not allowed");
        if (demoMode || !liveEnabled || !chatAttachments) return fail(403, "live_disabled", "agent messaging is disabled");
        return await handleAttachmentUpload(req, chatAttachments);
      }
      if (path.startsWith("/api/agent/attachment/")) {
        if (method !== "GET" && method !== "HEAD") return fail(405, "method", "method not allowed");
        if (demoMode || !liveEnabled || !attachmentResolver) return fail(403, "live_disabled", "agent messaging is disabled");
        const rest = path.slice("/api/agent/attachment/".length);
        const auth = authorizeAttachmentRead(req, rest.split("/", 1)[0]!);
        if ("denied" in auth) return auth.denied;
        const pdfInfoMatch = /^([0-9a-f]{32})\/pdf$/.exec(rest);
        if (pdfInfoMatch) return withPrincipalHeaders(await serveChatAttachmentPdfInfo(pdfInfoMatch[1]!, req, attachmentResolver, pdfRenderer), auth.principal);
        const pdfPageMatch = /^([0-9a-f]{32})\/pdf\/page\/([^/]+)$/.exec(rest);
        if (pdfPageMatch) return withPrincipalHeaders(await serveChatAttachmentPdfPage(pdfPageMatch[1]!, pdfPageMatch[2]!, url, req, attachmentResolver, pdfRenderer), auth.principal);
        return withPrincipalHeaders(serveChatAttachment(rest, req, attachmentResolver), auth.principal);
      }
      if (path === "/api/comment/attachment") {
        if (method !== "POST") return fail(405, "method", "method not allowed");
        if ((!liveEnabled && !demoMode) || !commentAttachments) return fail(403, "live_disabled", "attachments are disabled");
        return await handleAttachmentUpload(req, commentAttachments, "/api/comment/attachment");
      }
      if (path.startsWith("/api/comment/attachment/")) {
        if (method !== "GET" && method !== "HEAD") return fail(405, "method", "method not allowed");
        if ((!liveEnabled && !demoMode) || !commentAttachments) return fail(403, "live_disabled", "attachments are disabled");
        const rest = path.slice("/api/comment/attachment/".length);
        const auth = authorizeAttachmentRead(req, rest.split("/", 1)[0]!);
        if ("denied" in auth) return auth.denied;
        const pdfInfoMatch = /^([0-9a-f]{32})\/pdf$/.exec(rest);
        if (pdfInfoMatch) return withPrincipalHeaders(await serveChatAttachmentPdfInfo(pdfInfoMatch[1]!, req, commentAttachments, pdfRenderer), auth.principal);
        const pdfPageMatch = /^([0-9a-f]{32})\/pdf\/page\/([^/]+)$/.exec(rest);
        if (pdfPageMatch) return withPrincipalHeaders(await serveChatAttachmentPdfPage(pdfPageMatch[1]!, pdfPageMatch[2]!, url, req, commentAttachments, pdfRenderer), auth.principal);
        return withPrincipalHeaders(serveChatAttachment(rest, req, commentAttachments), auth.principal);
      }
      if (method === "GET" && path === "/api/history") {
        if (!liveEnabled && !demoMode) return fail(403, "live_disabled", "LIVE mode is disabled");
        const body: HistoryResponse = {
          ok: true,
          items: providerRegistry
            .historyItems(parseHistoryLimit(url.searchParams.get("limit")), url.searchParams.get("agent") || undefined)
            .map((r) => stripHistorySnapshot(withReceipt(r))),
        };
        return json(body);
      }
      if (path.startsWith("/api/history/")) {
        if (method !== "GET") return fail(405, "method", "method not allowed", { Allow: "GET" });
        if (!liveEnabled && !demoMode) return fail(403, "live_disabled", "LIVE mode is disabled");
        const rawSeg = path.slice("/api/history/".length);
        if (!rawSeg || rawSeg.includes("/")) return fail(400, "bad_history_id", "invalid history id");
        let historyId: string;
        try {
          historyId = decodeURIComponent(rawSeg);
        } catch {
          return fail(400, "bad_history_id", "invalid history id");
        }
        if (!isValidHistoryId(historyId)) return fail(400, "bad_history_id", "invalid history id");
        const detail = await historyDetail.resolve(historyId);
        if (!detail) return fail(404, "not_found", "history record not found");
        return json({ ...detail, item: providerRegistry.withMedia(detail.item) });
      }
      if (method === "POST" && path === "/api/test-card") {
        if (!liveEnabled && !demoMode) throw new DispatchError("live_disabled", "LIVE mode is disabled", 403);
        if (!inbox) {
          throw new DispatchError("inbox_disabled", demoMode ? "the sample deck already shows test cards (SWIPEDUCK_DEMO=1)" : "test cards use the inbox, which is off on this server", 409);
        }
        const language = url.searchParams.get("practice");
        const { ask } = inbox.create(practiceAsk(language), undefined, language === "ja" || language === "en");
        log(`[test-card] #${ask.itemNumber}`);
        return json({ ok: true, ask, cardId: ask.cardId }, 201);
      }
      // `reuse=1`: the page's own refetch after a poll's `queue_changed`. Anything else (a refresh by
      // hand above all) is read from Orca now.
      if (method === "GET" && path === "/api/queue") return queue(backendParam(url), url.searchParams.get("reuse") === "1");
      if (method === "GET" && path === "/api/summary") {
        const rawMode = url.searchParams.get("mode");
        if (rawMode !== null && rawMode !== "live" && rawMode !== "demo") {
          throw new DispatchError("bad_mode", 'mode must be "live" or "demo"', 400);
        }
        const useDemo = rawMode === "demo" || demoMode;
        if (useDemo) return json({ ...buildDemoSummary(Date.now()), chat: { totalUnread: 0, latest: null } } satisfies SummaryResponse);
        if (!liveEnabled) return fail(403, "live_disabled", "LIVE mode is disabled on this server (SWIPEDUCK_LIVE=0)");
        let cards;
        let complete = false;
        try {
          const q = await providerRegistry.fetchQueue("/api/summary", { reuse: events.pollChangeWithin(SUMMARY_REUSE_MS) });
          cards = q.cards;
          complete = q.errors.length === 0;
        } catch {
          // Graceful degradation: summary polling never fails with 500/502 on Orca CLI outage.
          cards = inbox ? inbox.pendingCards() : [];
        }
        const updatedAtByCardId = new Map<string, number>();
        if (inbox) {
          for (const ask of inbox.list("pending")) updatedAtByCardId.set(ask.cardId, ask.updatedAt);
        }
        const activeWork: SummaryActiveWork[] = providers.orca ? await adapter.fetchActiveWork() : [];
        const unread = await chatUnread.getUnread().catch(() => chatUnread.summary());
        // Read notification settings AFTER all async fetches so a showPreview=false or mute update
        // made while waiting takes effect immediately on this response.
        const settings = notifySettings.get();
        // U3 Q6/Q8/Q9: Android notifications & widget consume /api/summary, so exclude priority:"low"
        // and mutedAgents from pendingCount/urgentCount/topCards/pending, and hide title/ask when showPreview=false.
        const audibleCards = cards.filter((c) => c.priority !== "low" && !isAgentMuted(c.botName, settings.mutedAgents));
        const serverTime = Date.now();
        const summary: SummaryResponse = buildSummary({
          cards: audibleCards,
          complete,
          activeWork,
          updatedAtByCardId,
          serverTime,
          showPreview: settings.showPreview,
        });
        // Chat replies for the Android app. Exclude mutedAgents, suppress replies at or before
        // unmutedSeq, order strictly by monotonic seq (desc), and omit channelLabel/text when showPreview is off.
        const rowsByChannel = new Map<string, ReturnType<typeof messageLog.all>[number][]>();
        for (const row of messageLog.all()) {
          let list = rowsByChannel.get(row.channel);
          if (!list) {
            list = [];
            rowsByChannel.set(row.channel, list);
          }
          list.push(row);
        }
        const eligibleChannels: Array<SummaryChatCandidate & { bestText?: string }> = [];
        for (const [agent, entry] of Object.entries(unread.byAgent)) {
          if (isAgentMuted(agent, settings.mutedAgents)) continue;
          for (const chKey of entry.unreadChannels) {
            const ch = unread.byChannel[chKey];
            if (!ch) continue;
            const readAt = chatUnread.readStore.get(chKey);
            const readSeq = chatUnread.readStore.getSeq(chKey);
            const rows = rowsByChannel.get(chKey) ?? [];
            let eligibleCount = 0;
            let bestSeq = -1;
            let bestAt = 0;
            let bestText: string | undefined;
            for (const row of rows) {
              if (row.role !== "agent") continue;
              if (!isReplyUnread(row, readAt, readSeq)) continue;
              const at = arrivedAt(row);
              const seq = row.seq ?? 0;
              if (notifySettings.isSuppressedByUnmute(agent, seq)) continue;
              eligibleCount++;
              if (seq > bestSeq || (seq === bestSeq && at > bestAt)) {
                bestSeq = seq;
                bestAt = at;
                bestText = row.text;
              }
            }
            if (eligibleCount <= 0) continue;
            eligibleChannels.push({ agent, channelKey: chKey, at: bestAt, seq: bestSeq, unreadCount: eligibleCount, bestText });
          }
        }
        eligibleChannels.sort(
          (a, b) => ((b.seq ?? 0) - (a.seq ?? 0)) || (b.at - a.at) || a.channelKey.localeCompare(b.channelKey, "en"),
        );
        if (settings.showPreview) {
          for (let idx = 0; idx < Math.min(eligibleChannels.length, SUMMARY_CHAT_CHANNELS_MAX); idx++) {
            const item = eligibleChannels[idx]!;
            const rows = rowsByChannel.get(item.channelKey) ?? [];
            let rawLabel = unread.latest && unread.latest.channelKey === item.channelKey ? unread.latest.channelLabel : undefined;
            if (!rawLabel) {
              for (let i = rows.length - 1; i >= 0; i--) {
                const title = rows[i]!.title?.trim();
                if (title) {
                  rawLabel = title;
                  break;
                }
              }
            }
            item.channelLabel = clipNotifyText(rawLabel, NOTIFY_TITLE_MAX) || undefined;
            item.text = item.bestText ? clipNotifyText(notifyPlainText(item.bestText), NOTIFY_TITLE_MAX) || undefined : undefined;
          }
        }
        summary.chat = buildSummaryChat(eligibleChannels, {
          showPreview: settings.showPreview,
          ...(messageLog.isCorrupt() ? {} : { serverSeq: messageLog.currentSeq() }),
        });
        // Web UI Queue Zero receipt (never rendered by Android notifications/widgets).
        if (opts.codexReceipt) {
          const latest = providerRegistry.historyItems(1)[0];
          const receipt = latest && withReceipt(latest).codexReceipt;
          if (latest && receipt) summary.latestCodex = { itemNumber: latest.itemNumber, title: latest.title, receipt };
        }
        return json(summary);
      }
      if (method === "GET" && path === "/api/connect-qr") {
        const rawUrl = url.searchParams.has("url") ? (url.searchParams.get("url") ?? "") : null;
        const resolved = resolveConnectQrTarget(rawUrl, req, allowed, publicOrigin);
        let svg: string;
        try {
          svg = renderQrSvg(resolved.url);
        } catch (e) {
          throw new DispatchError("bad_url", (e as Error).message, 400);
        }
        const body: ConnectQrResponse = {
          ok: true,
          url: resolved.url,
          svg,
          note: CONNECT_QR_NOTE,
          reachability: resolved.reachability,
          requiresTailscale: resolved.requiresTailscale,
          fallbackUsed: resolved.fallbackUsed,
        };
        return json(body);
      }
      if (path === "/api/demo-share/status" || path === "/api/demo-share/start" || path === "/api/demo-share/stop") {
        if (!demoShare || demoMode) {
          return fail(403, "demo_share_disabled", "Guest demo share is disabled on this server");
        }
        if (path === "/api/demo-share/status") {
          if (method !== "GET") return fail(405, "method", "method not allowed", { Allow: "GET" });
          return json(demoShare.status());
        }
        if (path === "/api/demo-share/start") {
          if (method !== "POST") return fail(405, "method", "method not allowed", { Allow: "POST" });
          let minutes: number | undefined;
          const ct = req.headers.get("content-type") ?? "";
          if (ct.toLowerCase().startsWith("application/json")) {
            const raw = await readJson<unknown>(req, true);
            if (raw !== null && (typeof raw !== "object" || Array.isArray(raw))) {
              throw new DispatchError("bad_body", "body must be a JSON object", 400);
            }
            const rec = (raw ?? {}) as Record<string, unknown>;
            if (rec.minutes !== undefined) {
              if (typeof rec.minutes !== "number" || !Number.isFinite(rec.minutes)) {
                throw new DispatchError("bad_minutes", "minutes must be a finite number (1-60)", 400);
              }
              minutes = rec.minutes;
            }
          } else {
            try {
              await readBoundedBytes(req, 0);
            } catch (e) {
              if (e instanceof BodyTooLargeError) throw new DispatchError("too_large", "body too large", 413);
              throw e;
            }
          }
          return json(demoShare.start({ minutes }));
        }
        if (method !== "POST") return fail(405, "method", "method not allowed", { Allow: "POST" });
        return json(demoShare.stop());
      }
      if (method === "GET" && path.startsWith("/api/bot-avatar/")) {
        return serveBotAvatar(path.slice("/api/bot-avatar/".length), avatars, SECURITY_HEADERS, normalizeAvatarTheme(url.searchParams.get("theme")));
      }
      if ((method === "GET" || method === "HEAD") && path.startsWith("/api/media/")) {
        const rest = path.slice("/api/media/".length);
        const pdfInfoMatch = /^([0-9a-f]{32})\/pdf$/.exec(rest);
        if (pdfInfoMatch) return await servePdfInfo(pdfInfoMatch[1]!, req);
        const pdfPageMatch = /^([0-9a-f]{32})\/pdf\/page\/([^/]+)$/.exec(rest);
        if (pdfPageMatch) return await servePdfPage(pdfPageMatch[1]!, pdfPageMatch[2]!, url, req);
        return serveMedia(rest, req, url);
      }
      if (path.startsWith(HISTORY_MEDIA_URL_PREFIX)) {
        if (method !== "GET" && method !== "HEAD") return fail(405, "method", "method not allowed", { Allow: "GET, HEAD" });
        if (!liveEnabled && !demoMode) return fail(403, "live_disabled", "LIVE mode is disabled");
        return await serveHistoryMedia(path.slice(HISTORY_MEDIA_URL_PREFIX.length), req, url, historyMedia, pdfRenderer);
      }
      if ((method === "GET" || method === "HEAD") && path.startsWith("/api/sandbox-media/")) {
        return serveSandboxMedia(path.slice("/api/sandbox-media/".length), req, publicDir);
      }
      if (method === "POST" && path === "/api/decide") {
        const raw = await readJson<DecisionPayload>(req);
        const runMode = backendFor(raw.mode);
        if (runMode === "live" && !liveEnabled) throw new DispatchError("live_disabled", "LIVE mode is disabled", 403);
        const p: DecisionPayload = { ...raw, mode: runMode };
        // Allow two target checks, preflight, the 30s preset limit and a fallback handoff.
        server?.timeout?.(req, 4 * ORCA_TIMEOUT_MS / 1000 + 30 + 5);
        // Routed by card id: inbox:* -> the inbox, orca:* (and unknown ids) -> Orca, demo -> the sample deck.
        // The adapter drops its old reads itself when an answer to an Orca card ends. The action of any other
        // card may have changed an Orca item too.
        const { provider, result, replayed } = await providerRegistry.decide(p).finally(() => {
          if (!String(p.cardId).startsWith(ORCA_CARD_PREFIX)) adapter.forgetReads();
        });
        if (!replayed && result.ok && runMode === "live" && provider.id === "orca") {
          metrics.recordCardSettled({
            source: "orca",
            agent: p.botName,
            kind: "answered",
            handling: result.handling ?? "action_required",
            actionOutcome: result.actionOutcome,
            deliveryMode: result.wakeTriggered === false ? "none" : "immediate",
          });
        }
        log(`[decide] ${logSource(provider.id, runMode)} ${sanitizeLogValue(p.cardId)} ${sanitizeLogValue(p.answers ? "answers" : p.direction)} sent=${result.sent}${replayed ? " replayed" : ""}`);
        return json(acknowledge(result, p.cardId));
      }
      if (method === "POST" && path === "/api/clarify") {
        const raw = await readJson<ClarifyPayload>(req);
        const runMode = backendFor(raw.mode);
        if (runMode === "live" && !liveEnabled) throw new DispatchError("live_disabled", "LIVE mode is disabled", 403);
        const p: ClarifyPayload = { ...raw, mode: runMode };
        if (runMode === "live" && !lexicon) throw new DispatchError("lexicon_unavailable", lexiconError, 503);
        const { provider, result, request, card, replayed } = await providerRegistry.clarify(p);
        let lexiconAdded: string[] = [];
        if (replayed) {
          // Already handled by the first request with this requestId: never count the words twice.
          log(`[clarify] ${logSource(provider.id, runMode)} ${sanitizeLogValue(p.cardId)} ${sanitizeLogValue(request.reasons.join("+"))} sent=${result.sent} replayed`);
          return json({ ...acknowledge(result, p.cardId), lexiconAdded });
        }
        if (result.ok && runMode === "live" && provider.id === "orca") {
          metrics.recordCardSettled({
            source: "orca",
            agent: p.botName,
            kind: "clarify",
            handling: result.handling ?? "action_required",
            actionOutcome: result.actionOutcome,
            deliveryMode: result.wakeTriggered === false ? "none" : "immediate",
          });
        }
        if (captures.enabled && result.ok && runMode === "live" && (provider.id === "inbox" || provider.id === "orca")) {
          try {
            await captures.capture({
              ...request, provider: provider.id === "inbox" ? "inbox" : "orca", cardId: p.cardId,
              source: card ? `${card.botName}#${card.itemNumber}` : p.cardId,
              questionExcerpt: card?.question || card?.layers.decide || card?.title || "",
            });
          } catch {
            // The provider already accepted the request. Never log untrusted event data.
            log("[clarify] could not save capture");
          }
        }
        if (request.unknownTerms.length) {
          if (runMode === "sandbox") {
            // SANDBOX: same message rules, logged; words go to the memory lexicon only.
            lexiconAdded = await sandboxLexicon.addUnknown(request.unknownTerms, card ? `${card.botName}#${card.itemNumber}` : "SANDBOX");
          } else if (card) {
            try {
              lexiconAdded = await lexicon!.addUnknown(request.unknownTerms, `${card.botName}#${card.itemNumber}`);
            } catch (e) {
              // The hand-off already went out (or the ask is resolved); report the dictionary failure without failing it.
              log(`[lexicon] ${(e as Error).message}`);
              return json({ ...acknowledge(result, p.cardId), lexiconAdded, lexiconError: (e as Error).message });
            }
          }
        }
        log(`[clarify] ${logSource(provider.id, runMode)} ${sanitizeLogValue(p.cardId)} ${sanitizeLogValue(request.reasons.join("+"))} sent=${result.sent}`);
        return json({ ...acknowledge(result, p.cardId), lexiconAdded });
      }
      if (method === "GET" && path === "/api/lexicon") {
        const backend = backendParam(url);
        if (backend === "live" && !liveEnabled) return fail(403, "live_disabled", "LIVE mode is disabled");
        return json(lexiconBody(lexiconFor(backend)));
      }
      if (method === "POST" && path === "/api/lexicon") {
        const p = await readJson<LexiconOpPayload>(req);
        const mode = backendFor(p.mode);
        if (mode === "live" && !liveEnabled) throw new DispatchError("live_disabled", "LIVE mode is disabled", 403);
        if (mode === "live" && p.confirmLive !== true) throw new DispatchError("confirm_live", "LIVE lexicon writes need confirmLive: true");
        if (typeof p.word !== "string") throw new DispatchError("bad_word", "word must be a string");
        if (p.note !== undefined && typeof p.note !== "string") throw new DispatchError("bad_note", "note must be a string");
        const lex = lexiconFor(mode);
        switch (p.op) {
          case "add":
            await lex.add(p.word, p.note, false);
            break;
          case "known":
            await lex.setKnown(p.word, true);
            break;
          case "unknown":
            await lex.setKnown(p.word, false);
            break;
          case "note":
            await lex.setNote(p.word, p.note ?? "");
            break;
          case "remove":
            await lex.remove(p.word);
            break;
          default:
            throw new DispatchError("bad_op", "op must be add, known, unknown, note or remove");
        }
        return json(lexiconBody(lex));
      }
      if (method === "POST" && path === "/api/comment") {
        const raw = await readJson<CommentPayload>(req);
        const runMode = backendFor(raw.mode);
        if (runMode === "live" && !liveEnabled) throw new DispatchError("live_disabled", "LIVE mode is disabled", 403);
        const p: CommentPayload = { ...raw, mode: runMode };
        const { provider, result, replayed } = await providerRegistry.comment(p);
        if (!replayed && result.ok && runMode === "live" && provider.id === "orca") {
          metrics.recordCardSettled({
            source: "orca",
            agent: p.botName,
            kind: "comment",
            handling: result.handling ?? "action_required",
            actionOutcome: result.actionOutcome,
            deliveryMode: result.wakeTriggered === false ? "none" : "immediate",
          });
        }
        log(`[comment] ${logSource(provider.id, runMode)} ${sanitizeLogValue(p.cardId)} sent=${result.sent}${replayed ? " replayed" : ""}`);
        return json(acknowledge(result, p.cardId));
      }
      return fail(404, "not_found", "unknown API route");
    }

    if (method !== "GET" && method !== "HEAD") return fail(405, "method", "method not allowed");
    if (path === "/" || path === "/index.html") return serveIndex(req);
    return await serveStatic(path, req);
  }

  /** Log label of an answer: "inbox" for inbox cards, else "demo" / "live" (unchanged wording). */
  const logSource = (providerId: string, runMode: RunMode): string => (providerId === "inbox" ? "inbox" : demoMode ? "demo" : runMode);

  async function fetch(req: Request, server?: ServerHandle): Promise<Response> {
    // /api/inbox/* and /mcp are for programmatic agents: per-agent or legacy Bearer token.
    // Browser admin routes (/api/notify/settings, /api/agent-tokens*) enforce guardBrowserAdminRequest on every method.
    const reqPath = safePathname(req.url);
    if (reqPath.startsWith("/api/android/")) return androidRelease(req, androidDistribution);
    let principal: InboxPrincipal | null = null;
    if (isInboxPath(reqPath) || isMcpPath(reqPath)) {
      const auth = guardInbox(req);
      if (!auth.ok) {
        log(`[guard] ${req.method} ${safePathname(req.url)} -> ${auth.failure.status} ${auth.failure.code}: ${auth.failure.error}`);
        return fail(auth.failure.status, auth.failure.code, auth.failure.error);
      }
      principal = auth.principal;
    } else if (isBrowserAdminPath(reqPath)) {
      const denied = guardBrowserAdminRequest(req, allowed, token);
      if (denied) {
        log(`[guard] ${req.method} ${safePathname(req.url)} -> ${denied.status} ${denied.code}: ${denied.error}`);
        return fail(denied.status, denied.code, denied.error);
      }
    } else {
      const denied = guardRequest(req, allowed, token);
      if (denied) {
        log(`[guard] ${req.method} ${safePathname(req.url)} -> ${denied.status} ${denied.code}: ${denied.error}`);
        return fail(denied.status, denied.code, denied.error);
      }
    }
    try {
      return await gzipJson(req, reqPath, await route(req, server, principal));
    } catch (e) {
      if (e instanceof DispatchError || e instanceof LexiconError || e instanceof AgentTokenError) {
        log(`[dispatch] ${req.method} ${safePathname(req.url)} -> ${e.status} ${e.code}: ${e.message}`);
        return withPrincipalHeaders(fail(e.status, e.code, e.message), principal);
      }
      log(`[error] ${(e as Error).stack ?? e}`);
      return fail(500, "internal", "internal error");
    }
  }

  function guardInbox(req: Request): InboxGuardResult {
    if (!inbox) {
      if (!isAllowedHost(req.headers.get("host"), allowed)) {
        return { ok: false, failure: { status: 403, code: "bad_host", error: "Host is not allowed" } };
      }
      return { ok: false, failure: { status: 403, code: "inbox_disabled", error: "the inbox is not enabled on this server" } };
    }
    return authenticateInboxRequest(req, allowed, { inboxToken, agentTokens });
  }

  return { fetch, token, adapter, questionGate, registry, selfTest, demoMode, sandboxLog, lexicon, lexiconSync, sandboxLexicon, avatars, providers, inbox, providerRegistry, events, webPush, history, railPrefs, quickReplies, demoShare, chatUnread, inboxChats, agentActivity, agentTokens, notifyHub, notifySettings, metrics, invalidateChatCache };
}

export function startServer(opts: AppOptions & { host?: string; port?: number } = {}) {
  const app = createApp(opts);
  const hostname = opts.host ?? envValue("HOST") ?? "127.0.0.1";
  const warn = opts.log ?? ((msg: string) => console.warn(msg));
  if (!isLoopbackHost(hostname)) {
    warn(
      `[SECURITY WARNING] SwipeDuck is binding to non-loopback host "${hostname}". ` +
        `Do not expose this server directly to an untrusted LAN — use Tailscale Serve or an authenticated HTTPS reverse proxy, ` +
        `and add the exact public hostname via SWIPEDUCK_ALLOWED_HOSTS.`,
    );
  }
  const server = Bun.serve(serveOptions(app, hostname, opts.port ?? Number(envValue("PORT") ?? 4177)));
  {
    // A stopped server stops watching bots' chats too (no Orca calls after stop()).
    const stopServer = server.stop.bind(server);
    const disposeServer = server[Symbol.dispose].bind(server);
    server.stop = async (force) => {
      app.notifyHub?.dispose();
      app.inbox?.dispose();
      app.events.closeAll();
      app.chatUnread.dispose();
      app.inboxChats?.dispose();
      app.agentActivity.dispose();
      app.agentTokens.dispose();
      await stopServer(force);
    };
    Object.defineProperty(server, Symbol.dispose, {
      configurable: true,
      writable: true,
      value() {
        app.notifyHub?.dispose();
        app.inbox?.dispose();
        app.events.closeAll();
        app.chatUnread.dispose();
        app.inboxChats?.dispose();
        app.agentActivity.dispose();
        app.agentTokens.dispose();
        disposeServer();
      },
    });
  }
  if (app.webPush || app.notifyHub || app.lexiconSync.getStatus().enabled || app.agentActivity.path !== null || app.agentTokens.path !== null) {
    // Bun exposes stop() and Symbol.dispose, with no close event.
    const stop = server.stop.bind(server);
    const dispose = server[Symbol.dispose].bind(server);
    let stopping = false;
    const detachSignals = () => {
      process.off("SIGINT", onInterrupt);
      process.off("SIGTERM", onTerminate);
    };
    const onSignal = async (signal: "SIGINT" | "SIGTERM") => {
      if (stopping) return;
      stopping = true;
      // Stay registered during cleanup so demo-share cannot re-raise the signal early.
      try {
        await server.stop(true);
      } finally {
        detachSignals();
        if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
      }
    };
    const onInterrupt = () => void onSignal("SIGINT");
    const onTerminate = () => void onSignal("SIGTERM");
    process.on("SIGINT", onInterrupt);
    process.on("SIGTERM", onTerminate);
    const shutdown = () => {
      if (!stopping) detachSignals();
      app.webPush?.dispose();
      app.lexiconSync.dispose();
    };
    server.stop = async (force) => {
      shutdown();
      await Promise.all([stop(force), app.lexiconSync.flush()]);
    };
    Object.defineProperty(server, Symbol.dispose, {
      value() {
        shutdown();
        dispose();
      },
    });
  }
  return { app, server };
}

/**
 * Seconds a connection may stay idle (Bun's default is 10). Bun only applies it while a request is
 * not fully received or a response stream is idle; the live stream and long polls extend it per
 * request with `server.timeout(req, …)`.
 */
export const SERVER_IDLE_TIMEOUT_S = 30;
/** Hard upper bound on any HTTP request body accepted by Bun.serve (70 MiB). */
export const SERVER_MAX_REQUEST_BODY_BYTES = 70 * 1024 * 1024;

/** The Bun.serve options of the HTTP server (exported for tests). */
export function serveOptions(app: Pick<App, "fetch">, hostname: string, port: number) {
  return {
    hostname,
    port,
    idleTimeout: SERVER_IDLE_TIMEOUT_S,
    maxRequestBodySize: SERVER_MAX_REQUEST_BODY_BYTES,
    fetch: app.fetch,
  };
}

/** Startup used by `bun src/server/index.ts` and `swipeduck start`: config.env, env checks, listen, report. */
export function runServerMain(opts: AppOptions & { host?: string; port?: number } = {}) {
  const cfg = startupConfig();
  if (cfg.loaded) console.log(`[config] ${cfg.path}: ${cfg.applied.length} setting(s) applied${cfg.applied.length ? ` (${cfg.applied.join(", ")})` : ""}`);
  if (opts.port === undefined) {
    const port = envValue("PORT");
    if (port !== undefined && (!/^\d+$/.test(port) || Number(port) > 65535)) throw new Error("Invalid PORT setting");
  }
  if (opts.providers === undefined && !/^(auto|all|orca|inbox)$/i.test(envValue("PROVIDERS")?.trim() ?? "auto")) {
    throw new Error("Invalid PROVIDERS setting");
  }
  if (!(opts.demoMode ?? envValue("DEMO") === "1")) ensureDataDir();
  const { app, server } = startServer({ log: (m) => console.log(m), ...opts });
  console.log(`SwipeDuck ${VERSION} listening on http://${server.hostname}:${server.port}${app.demoMode ? " (demo preview: sample deck, nothing is sent)" : ""}`);
  console.log(`self-test: ${app.selfTest.ok ? "PASS" : "FAIL"} ${JSON.stringify(app.selfTest.checks)}`);
  // Never the inbox token itself: agents read it from the token file (see docs/INTEGRATIONS.md).
  console.log(`providers: orca=${app.providers.orca} inbox=${app.inbox !== null}${app.inbox ? ` (Bearer token: SWIPEDUCK_INBOX_TOKEN or the token file, default <data dir>/inbox-token; MCP: /mcp or \`swipeduck mcp\`)` : ""}`);
  if (app.lexicon?.path) console.log(`lexicon: ${formatDisplayPath(app.lexicon.path, homedir())}`);
  const rawPub = envValue("PUBLIC_URL")?.trim();
  if (rawPub) {
    const parsedPub = parsePublicUrl(rawPub);
    if (parsedPub) console.log(`public url: ${parsedPub}`);
    else console.warn("[config] SWIPEDUCK_PUBLIC_URL is invalid and was ignored (expected http(s)://host[:port] without credentials)");
  }
  if (!app.selfTest.ok) console.error("self-test failed; run `bun run build` first");
  return { app, server };
}

if (import.meta.main) runServerMain();
