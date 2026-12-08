// Same-origin JSON API client: CSRF token (meta tag + 403 refresh & retry), GET / POST helpers and
// typed wrappers for every deck endpoint. No DOM beyond reading the token meta tag.

import type {
  ClarifyPayload,
  CommentPayload,
  ConnectQrResponse,
  DecisionPayload,
  DemoShareStatusResponse,
  DemoShareStopResponse,
  HistoryResponse,
  LexiconOpPayload,
  LexiconResponse,
  QueueResponse,
  SummaryResponse,
} from "../shared/types";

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
  fetchImpl?: typeof fetch;
}

export async function apiGet<T>(path: string, opts: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<T> {
  const f = opts.fetchImpl ?? fetch;
  const res = await f(path, { cache: "no-store", credentials: "same-origin", ...(opts.signal ? { signal: opts.signal } : {}) });
  const data = (await res.json().catch(() => ({}))) as T & Json;
  if (!res.ok || data.ok === false) throw new ApiError(data.error ?? `HTTP ${res.status}`, res.status, data.code);
  return data;
}

export async function apiPost<T = unknown>(path: string, body: unknown, opts: PostOptions = {}): Promise<T> {
  const f = opts.fetchImpl ?? fetch;
  const res = await f(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": getToken() },
    body: JSON.stringify(body),
    keepalive: opts.keepalive ?? true,
    credentials: "same-origin",
  });
  const data = (await res.json().catch(() => ({}))) as T & Json;
  if (res.status === 403 && data.code === "csrf" && (opts.retry ?? true)) {
    await refreshToken(f);
    return apiPost<T>(path, body, { ...opts, retry: false });
  }
  if (!res.ok || data.ok === false) throw new ApiError(data.error ?? `HTTP ${res.status}`, res.status, data.code);
  return data;
}

// ---------------------------------------------------------------------------
// Typed endpoints
// ---------------------------------------------------------------------------
export interface DispatchResponse {
  ok?: boolean;
  message?: string;
  sent?: boolean;
  sandbox?: boolean;
}

export interface HealthResponse {
  ok: boolean;
  [key: string]: unknown;
}

export interface TestCardResponse {
  ok: true;
  cardId: string;
}

export const fetchQueue = (): Promise<QueueResponse> => apiGet<QueueResponse>("/api/queue?mode=live");
export const fetchHealth = (): Promise<HealthResponse> => apiGet<HealthResponse>("/api/health");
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
export const fetchHistory = (limit = 20): Promise<HistoryResponse> => apiGet<HistoryResponse>(`/api/history?limit=${Math.max(1, Math.min(100, Math.floor(limit)))}`);
export const postTestCard = (): Promise<TestCardResponse> => apiPost<TestCardResponse>("/api/test-card", {});
export const postDecide = (p: DecisionPayload): Promise<DispatchResponse> => apiPost<DispatchResponse>("/api/decide", p);
export const postComment = (p: CommentPayload): Promise<DispatchResponse> => apiPost<DispatchResponse>("/api/comment", p);
export const postClarify = (p: ClarifyPayload): Promise<DispatchResponse> => apiPost<DispatchResponse>("/api/clarify", p);

export type ActionPath = "/api/decide" | "/api/comment" | "/api/clarify";

/** Delivers a queued action by path (used by the undo pipeline). */
export function postAction(path: ActionPath, body: DecisionPayload | CommentPayload | ClarifyPayload): Promise<DispatchResponse> {
  return apiPost<DispatchResponse>(path, body);
}
