// Same-origin JSON API client: CSRF token (meta tag + 403 refresh & retry), GET / POST helpers and
// typed wrappers for every deck endpoint. No DOM beyond reading the token meta tag.

import type {
  ClarifyPayload,
  CommentPayload,
  ConnectQrResponse,
  DecisionPayload,
  DemoShareStatusResponse,
  DemoShareStopResponse,
  HistoryDetailResponse,
  HistoryResponse,
  LexiconOpPayload,
  LexiconResponse,
  OptionOnSelect,
  OutcomeResponse,
  QueueResponse,
  ResolutionHandling,
  SummaryResponse,
} from "../shared/types";
import type { QuickReplies, QuickRepliesResponse } from "../shared/quick-replies";
import type { RailAvatarUploadResponse, RailPrefs, RailPrefsResponse } from "../shared/rail-prefs";
import type { NotifySettingsPatch, NotifySettingsResponse } from "../shared/notify";
import type {
  AgentTokenCreateResponse,
  AgentTokenDeleteResponse,
  AgentTokenGraceHours,
  AgentTokenPolicy,
  AgentTokenPolicyResponse,
  AgentTokenRevokeResponse,
  AgentTokenRotateResponse,
  AgentTokenScope,
  AgentTokensListResponse,
} from "../shared/agent-tokens";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * An answer POST whose outcome is not known: the request may have been delivered although no usable
 * response came back. The client must confirm it with GET /api/outcome instead of assuming failure.
 * - network: fetch rejected (connection dropped, app suspended, offline).
 * - proxy_5xx: a 5xx that is not a SWIPEDECK JSON error (e.g. a reverse proxy's 502 / 503 / 504 page).
 * - send_unknown: the server's own 504: the send command timed out after it may have been accepted.
 */
export class AmbiguousSendError extends Error {
  constructor(
    readonly kind: "network" | "proxy_5xx" | "send_unknown",
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "AmbiguousSendError";
  }
}

/** Bodies above this many UTF-8 bytes are sent without `keepalive` (browsers reject keepalive bodies over 64 KiB). */
export const KEEPALIVE_MAX_BYTES = 48_000;

/** A fresh idempotency key for one owner action (REQUEST_ID_RE-compatible). */
export function newRequestId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  try {
    if (c && typeof c.randomUUID === "function") return c.randomUUID();
  } catch {
    /* insecure context: fall through */
  }
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const TOKEN_RE = /name="swipedeck-token" content="([^"]+)"/;

let token: string | null = null;

/** The CSRF token from <meta name="swipedeck-token"> (cached; refreshed on a 403 `csrf`). */
export function getToken(): string {
  if (token === null) {
    token = typeof document === "undefined" ? "" : (document.querySelector<HTMLMetaElement>('meta[name="swipedeck-token"]')?.content ?? "");
  }
  return token;
}

export function setToken(value: string): void {
  token = value;
}

/** Re-reads the token from a fresh `/` (the server rotates it on restart). */
export async function refreshToken(fetchImpl: typeof fetch = fetch): Promise<void> {
  const html = await (await fetchImpl("/", { cache: "no-store" })).text();
  const m = TOKEN_RE.exec(html);
  if (m?.[1]) token = m[1];
}

type Json = { ok?: boolean; error?: string; code?: string };

export interface PostOptions {
  /** Retry once after refreshing the CSRF token on 403 `csrf` (default true). */
  retry?: boolean;
  /** Survive page unload (default true; decisions are flushed on pagehide). */
  keepalive?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export async function apiGet<T>(path: string, opts: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<T> {
  const f = opts.fetchImpl ?? fetch;
  const res = await f(path, { cache: "no-store", credentials: "same-origin", ...(opts.signal ? { signal: opts.signal } : {}) });
  const data = (await res.json().catch(() => null)) as (T & Json) | null;
  if (!res.ok || data?.ok === false) throw new ApiError(data?.error ?? `HTTP ${res.status}`, res.status, data?.code);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new ApiError("Invalid response", 502);
  return data;
}

async function apiWrite<T = unknown>(method: "POST" | "PUT", path: string, body: unknown, opts: PostOptions = {}): Promise<T> {
  const f = opts.fetchImpl ?? fetch;
  const payload = JSON.stringify(body);
  const keepalive = (opts.keepalive ?? true) && new TextEncoder().encode(payload).length <= KEEPALIVE_MAX_BYTES;
  let res: Response;
  try {
    res = await f(path, {
      method,
      headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": getToken() },
      body: payload,
      keepalive,
      ...(opts.signal ? { signal: opts.signal } : {}),
      credentials: "same-origin",
    });
  } catch (e) {
    // The request may or may not have reached the server.
    throw new AmbiguousSendError("network", (e as Error)?.message || "network error");
  }
  const raw = await res.text().catch(() => null);
  let data: (T & Json) | null = null;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") data = parsed as T & Json;
  } catch {
    data = null;
  }
  if (res.status === 403 && data?.code === "csrf" && (opts.retry ?? true)) {
    await refreshToken(f);
    return apiWrite<T>(method, path, body, { ...opts, retry: false });
  }
  if (!res.ok) {
    const code = typeof data?.code === "string" ? data.code : undefined;
    if (res.status === 504 && code === "send_unknown") throw new AmbiguousSendError("send_unknown", data?.error ?? "send outcome unknown", 504, code);
    if (res.status >= 500 && !code) throw new AmbiguousSendError("proxy_5xx", `HTTP ${res.status}`, res.status);
    throw new ApiError(data?.error ?? `HTTP ${res.status}`, res.status, code);
  }
  // A 2xx from a captive portal, a truncated stream or a proxy is not a receipt.
  // Route ambiguous replies through the same request-id verification as a lost connection.
  if (!data || typeof data.ok !== "boolean") throw new AmbiguousSendError("network", "Invalid response", res.status);
  const ok = data;
  if (ok.ok === false) throw new ApiError(ok.error ?? `HTTP ${res.status}`, res.status, ok.code);
  return ok;
}

export const apiPost = <T = unknown>(path: string, body: unknown, opts: PostOptions = {}): Promise<T> => apiWrite<T>("POST", path, body, opts);
export const apiPut = <T = unknown>(path: string, body: unknown, opts: PostOptions = {}): Promise<T> => apiWrite<T>("PUT", path, body, opts);

// ---------------------------------------------------------------------------
// Typed endpoints
// ---------------------------------------------------------------------------
export interface DispatchResponse {
  actionOutcome?: import("../shared/types").ActionOutcome;
  awaitingReceipt?: boolean;
  ok?: boolean;
  message?: string;
  sent?: boolean;
  sandbox?: boolean;
  handling?: ResolutionHandling;
  onSelect?: OptionOnSelect;
}

export interface HealthResponse {
  ok: boolean;
  [key: string]: unknown;
}

export interface TestCardResponse {
  ok: true;
  cardId: string;
}

/** `reuse`: only for a refetch that the server's own poll asked for; it may be answered from that poll. */
export const fetchQueue = async (opts: { reuse?: boolean } = {}): Promise<QueueResponse> => {
  const data = await apiGet<QueueResponse>(`/api/queue?mode=live${opts.reuse ? "&reuse=1" : ""}`, { signal: AbortSignal.timeout?.(20_000) });
  if (![data.cards, data.bots, data.errors].every(Array.isArray)) throw new ApiError("Invalid queue", 502);
  return data;
};
export const fetchHealth = (): Promise<HealthResponse> => apiGet<HealthResponse>("/api/health", { signal: AbortSignal.timeout?.(10_000) });
export const fetchSummary = (mode: "live" | "demo" = "live"): Promise<SummaryResponse> =>
  apiGet<SummaryResponse>(`/api/summary?mode=${mode === "demo" ? "demo" : "live"}`);
export const fetchConnectQr = (): Promise<ConnectQrResponse> => apiGet<ConnectQrResponse>("/api/connect-qr");
export const fetchDemoShareStatus = (): Promise<DemoShareStatusResponse> => apiGet<DemoShareStatusResponse>("/api/demo-share/status");
export const postDemoShareStart = (minutes?: number): Promise<DemoShareStatusResponse> =>
  apiPost<DemoShareStatusResponse>("/api/demo-share/start", minutes !== undefined ? { minutes } : {});
export const postDemoShareStop = (): Promise<DemoShareStopResponse> => apiPost<DemoShareStopResponse>("/api/demo-share/stop", {});
export const fetchLexicon = (): Promise<LexiconResponse> => apiGet<LexiconResponse>("/api/lexicon?mode=live");
export const postLexicon = (p: Omit<LexiconOpPayload, "mode" | "confirmLive">): Promise<LexiconResponse> =>
  apiPost<LexiconResponse>("/api/lexicon", { mode: "live", confirmLive: true, ...p });
export const fetchHistory = (limit = 20): Promise<HistoryResponse> => apiGet<HistoryResponse>(`/api/history?limit=${Math.max(1, Math.min(100, Math.floor(limit)))}`, { signal: AbortSignal.timeout?.(12_000) });
export const fetchHistoryDetail = (id: string, opts: { signal?: AbortSignal } = {}): Promise<HistoryDetailResponse> =>
  apiGet<HistoryDetailResponse>(`/api/history/${encodeURIComponent(id)}`, { signal: opts.signal ?? AbortSignal.timeout?.(12_000) });
export const fetchRailPrefs = (): Promise<RailPrefsResponse> => apiGet<RailPrefsResponse>("/api/rail-prefs", { signal: AbortSignal.timeout?.(8_000) });
export async function fetchNotifySettings(
  opts: { retry?: boolean; signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<NotifySettingsResponse> {
  const f = opts.fetchImpl ?? fetch;
  const signal = opts.signal ?? AbortSignal.timeout?.(8_000);
  const res = await f("/api/notify/settings", {
    method: "GET",
    cache: "no-store",
    credentials: "same-origin",
    headers: { "X-SwipeDeck-Token": getToken() },
    ...(signal ? { signal } : {}),
  });
  const data = (await res.json().catch(() => null)) as (Omit<NotifySettingsResponse, "ok"> & Json) | null;
  if (res.status === 403 && data?.code === "csrf" && (opts.retry ?? true)) {
    await refreshToken(f);
    return fetchNotifySettings({ ...opts, retry: false });
  }
  if (!res.ok || data?.ok === false) throw new ApiError(data?.error ?? `HTTP ${res.status}`, res.status, data?.code);
  if (!data || typeof data !== "object" || Array.isArray(data) || !data.settings) throw new ApiError("Invalid response", 502);
  return data as NotifySettingsResponse;
}
export const putNotifySettings = (patch: NotifySettingsPatch): Promise<NotifySettingsResponse> =>
  apiPut<NotifySettingsResponse>("/api/notify/settings", { v: 1, ...patch }, { keepalive: false });

export async function fetchAgentTokens(
  opts: { retry?: boolean; signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<AgentTokensListResponse> {
  const f = opts.fetchImpl ?? fetch;
  const signal = opts.signal ?? AbortSignal.timeout?.(8_000);
  const res = await f("/api/agent-tokens", {
    method: "GET",
    cache: "no-store",
    credentials: "same-origin",
    headers: { "X-SwipeDeck-Token": getToken() },
    ...(signal ? { signal } : {}),
  });
  const data = (await res.json().catch(() => null)) as (Omit<AgentTokensListResponse, "ok"> & Json) | null;
  if (res.status === 403 && data?.code === "csrf" && (opts.retry ?? true)) {
    await refreshToken(f);
    return fetchAgentTokens({ ...opts, retry: false });
  }
  if (!res.ok || data?.ok === false) throw new ApiError(data?.error ?? `HTTP ${res.status}`, res.status, data?.code);
  if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.tokens)) {
    throw new ApiError("Invalid response", 502);
  }
  return data as AgentTokensListResponse;
}

/** Gives up like the reads above: an answer that never comes must not leave the panel waiting forever. */
const agentTokenWrite = (): PostOptions => ({ keepalive: false, signal: AbortSignal.timeout?.(8_000) });

export const createAgentToken = (input: {
  agent: string;
  label?: string;
  scopes: AgentTokenScope[];
  expiresInDays: number | null;
}): Promise<AgentTokenCreateResponse> =>
  apiPost<AgentTokenCreateResponse>("/api/agent-tokens", input, agentTokenWrite());

/** `expectedPrefix`: the token on screen; the server refuses if it has been replaced since. */
export const rotateAgentToken = (
  id: string,
  input: { graceHours: AgentTokenGraceHours; expiresInDays: number | null; expectedPrefix: string },
): Promise<AgentTokenRotateResponse> =>
  apiPost<AgentTokenRotateResponse>(`/api/agent-tokens/${encodeURIComponent(id)}/rotate`, input, agentTokenWrite());

export const revokeAgentToken = (id: string): Promise<AgentTokenRevokeResponse> =>
  apiPost<AgentTokenRevokeResponse>(`/api/agent-tokens/${encodeURIComponent(id)}/revoke`, {}, agentTokenWrite());

export async function deleteAgentToken(
  id: string,
  opts: { retry?: boolean; signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<AgentTokenDeleteResponse> {
  const f = opts.fetchImpl ?? fetch;
  const signal = opts.signal ?? AbortSignal.timeout?.(8_000);
  const res = await f(`/api/agent-tokens/${encodeURIComponent(id)}`, {
    method: "DELETE",
    cache: "no-store",
    credentials: "same-origin",
    headers: { "X-SwipeDeck-Token": getToken() },
    ...(signal ? { signal } : {}),
  });
  const data = (await res.json().catch(() => null)) as (Omit<AgentTokenDeleteResponse, "ok"> & Json) | null;
  if (res.status === 403 && data?.code === "csrf" && (opts.retry ?? true)) {
    await refreshToken(f);
    return deleteAgentToken(id, { ...opts, retry: false });
  }
  if (!res.ok || data?.ok === false) throw new ApiError(data?.error ?? `HTTP ${res.status}`, res.status, data?.code);
  return { ok: true };
}

export const putAgentTokensPolicy = (patch: Partial<AgentTokenPolicy>): Promise<AgentTokenPolicyResponse> =>
  apiPut<AgentTokenPolicyResponse>("/api/agent-tokens/policy", patch, agentTokenWrite());
export const fetchQuickReplies = (): Promise<QuickRepliesResponse> => apiGet<QuickRepliesResponse>("/api/quick-replies", { signal: AbortSignal.timeout?.(8_000) });
export const putQuickReplies = (q: QuickReplies): Promise<QuickRepliesResponse> =>
  apiPut<QuickRepliesResponse>("/api/quick-replies", q, { keepalive: false, signal: AbortSignal.timeout?.(8_000) });
export const putRailPrefs = (p: Pick<RailPrefs, "order" | "hidden" | "overrides"> & { pinned?: string[]; iconOnly?: boolean }): Promise<RailPrefsResponse> =>
  apiPut<RailPrefsResponse>(
    "/api/rail-prefs",
    {
      v: 1,
      order: p.order,
      hidden: p.hidden,
      ...(p.pinned !== undefined ? { pinned: p.pinned } : {}),
      ...(p.iconOnly !== undefined ? { iconOnly: p.iconOnly } : {}),
      ...(p.overrides !== undefined ? { overrides: p.overrides } : {}),
    },
    { keepalive: false },
  );
export async function uploadRailAvatar(
  agent: string,
  file: Blob,
  filename = "avatar.webp",
  opts: { retry?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<RailAvatarUploadResponse> {
  const f = opts.fetchImpl ?? fetch;
  const form = new FormData();
  form.set("agent", agent);
  form.set("file", file, filename);
  const res = await f("/api/rail-avatar", {
    method: "POST",
    headers: { "X-SwipeDeck-Token": getToken() },
    body: form,
    credentials: "same-origin",
  });
  const data = (await res.json().catch(() => null)) as (Omit<Partial<RailAvatarUploadResponse>, "ok"> & Json) | null;
  if (res.status === 403 && data?.code === "csrf" && (opts.retry ?? true)) {
    await refreshToken(f);
    return uploadRailAvatar(agent, file, filename, { ...opts, retry: false });
  }
  if (!res.ok || data?.ok === false) throw new ApiError(data?.error ?? `HTTP ${res.status}`, res.status, data?.code);
  if (!data || typeof data.avatarId !== "string" || typeof data.avatarUrl !== "string" || !data.prefs) {
    throw new ApiError("Invalid response", 502);
  }
  return data as RailAvatarUploadResponse;
}
export const deleteRailAvatar = (agent: string): Promise<RailPrefsResponse> =>
  apiPost<RailPrefsResponse>("/api/rail-avatar/delete", { agent }, { keepalive: false });
export const postTestCard = (practice?: "ja" | "en"): Promise<TestCardResponse> =>
  apiPost<TestCardResponse>(practice ? "/api/test-card?practice=" + practice : "/api/test-card", {});
export const postDecide = (p: DecisionPayload): Promise<DispatchResponse> => apiPost<DispatchResponse>("/api/decide", p);
export const postComment = (p: CommentPayload): Promise<DispatchResponse> => apiPost<DispatchResponse>("/api/comment", p);
export const postClarify = (p: ClarifyPayload): Promise<DispatchResponse> => apiPost<DispatchResponse>("/api/clarify", p);

/** GET /api/outcome: what the server knows about an action's `requestId`. */
export const fetchOutcome = (requestId: string, opts: { fetchImpl?: typeof fetch } = {}): Promise<OutcomeResponse> =>
  apiGet<OutcomeResponse>(`/api/outcome?requestId=${encodeURIComponent(requestId)}`, { ...opts, signal: AbortSignal.timeout?.(8_000) });

export type ActionPath = "/api/decide" | "/api/comment" | "/api/clarify";

/** Delivers a queued action by path (used by the undo pipeline). */
export async function postAction(path: ActionPath, body: DecisionPayload | CommentPayload | ClarifyPayload): Promise<DispatchResponse> {
  const result = await apiPost<DispatchResponse>(path, body);
  if (result.sent !== true && result.sandbox !== true) throw new AmbiguousSendError("network", "Missing dispatch receipt");
  return result;
}
