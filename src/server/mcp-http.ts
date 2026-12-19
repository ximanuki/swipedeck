// Streamable HTTP MCP endpoint on the SWIPEDECK server: `/mcp` (MCP 2025-11-25 / 2025-06-18 / 2025-03-26 / 2024-11-05,
// stateless, JSON responses only — no SSE stream on this endpoint).
//
//   POST   /mcp  one JSON-RPC 2.0 message or a batch -> 200 JSON, or 202 (no body) when it held only
//                notifications / responses. `MCP-Protocol-Version` is echoed (negotiated on initialize).
//   GET    /mcp  405 (Allow: POST, DELETE): this server offers no server-initiated stream.
//   DELETE /mcp  200 { ok: true }: stateless, there is no session to end.
//
// Auth (applied before this module by the server, same as /api/inbox/*): Host allowlist + Bearer inbox
// token (constant-time). On top of that a browser `Origin` must name exactly the Host it was sent to
// (DNS-rebinding defence), so a page on another origin can never drive the tools.
//
// Tools run in-process: the shared MCP handler (src/mcp/protocol.ts) gets a `fetch` that calls the
// server's own inbox routes directly (no network hop). The HTTP request's AbortSignal is passed down,
// so a client that disconnects ends its ask_owner long-poll too.

import {
  createMcpHandler,
  INVALID_REQUEST,
  PARSE_ERROR,
  resolveMaxRpcWaitSeconds,
  SUPPORTED_PROTOCOL_VERSIONS,
  type JsonRpcResponse,
} from "../mcp/protocol";
import { bearerToken } from "./security";

export const MCP_PATH = "/mcp";

export function isMcpPath(path: string): boolean {
  return path === MCP_PATH;
}

export interface McpHttpOptions {
  /** The app's own request handler (guards included). */
  appFetch: (req: Request) => Promise<Response>;
  /** Fallback token reader when the caller did not send an Authorization header (legacy callers/tests). */
  inboxToken: () => string | null;
  /** Caller's raw Authorization header forwarded verbatim into internal appFetch (preserves per-agent tokens). */
  authorization?: string | null;
  version: string;
  agentName?: string;
  maxBodyBytes: number;
  headers: Record<string, string>;
  log?: (msg: string) => void;
  /**
   * Optional single-RPC wait cap override (defaults to SWIPEDECK_MCP_MAX_WAIT_SECONDS or 45 s). Always passed
   * through resolveMaxRpcWaitSeconds (floored, clamped 5..120; invalid -> 45) exactly like the env var, so the
   * schema maximum, the prose and the runtime wait can never diverge.
   */
  maxRpcWaitSeconds?: number;
}

type ServerHandle = { timeout?: (req: Request, seconds: number) => void };

/** Origin, when present, must be the same origin as the Host the request was sent to. */
export function sameOriginAsHost(origin: string | null, host: string | null): boolean {
  if (origin === null) return true;
  if (!host) return false;
  try {
    const u = new URL(origin);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return u.host.toLowerCase() === host.trim().toLowerCase();
  } catch {
    return false;
  }
}

/** The per-RPC cap `/mcp` enforces: a programmatic override when given, else the env var; both clamped 5..120. */
export function mcpHttpRpcWaitCapS(override: number | undefined): number {
  return override !== undefined && override !== null ? resolveMaxRpcWaitSeconds(override) : resolveMaxRpcWaitSeconds();
}

export async function handleMcpHttp(req: Request, opts: McpHttpOptions, server?: ServerHandle): Promise<Response> {
  const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
    new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...opts.headers, ...extra } });
  const host = req.headers.get("host");
  if (!sameOriginAsHost(req.headers.get("origin"), host)) {
    return json({ ok: false, code: "bad_origin", error: "Origin must match the Host of /mcp" }, 403);
  }
  const method = req.method.toUpperCase();
  if (method === "DELETE") return json({ ok: true });
  if (method !== "POST") return json({ ok: false, code: "method", error: "method not allowed (POST, DELETE)" }, 405, { Allow: "POST, DELETE" });

  // Trimmed before validation: a stray space / tab from a hand-written client config must not fail the check.
  const requestedHeader = req.headers.get("mcp-protocol-version");
  const requested = requestedHeader !== null ? requestedHeader.trim() || null : null;
  const mediaType = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (mediaType !== "application/json") return json({ ok: false, code: "content_type", error: "Content-Type must be application/json" }, 415);
  if (Number(req.headers.get("content-length") ?? "0") > opts.maxBodyBytes) return json({ ok: false, code: "too_large", error: "body too large" }, 413);
  const buf = await req.arrayBuffer();
  if (buf.byteLength > opts.maxBodyBytes) return json({ ok: false, code: "too_large", error: "body too large" }, 413);
  let msg: unknown;
  try {
    msg = JSON.parse(new TextDecoder().decode(buf));
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: PARSE_ERROR, message: "parse error: invalid JSON" } }, 400);
  }
  const batch = Array.isArray(msg);
  const messages = batch ? (msg as unknown[]) : [msg];
  if (messages.length === 0) return json({ jsonrpc: "2.0", id: null, error: { code: INVALID_REQUEST, message: "empty batch" } }, 400);

  const isInitOnly = messages.every((m) => m && typeof m === "object" && (m as { method?: unknown }).method === "initialize");
  if (requested !== null && !isInitOnly && !(SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) {
    return json({ jsonrpc: "2.0", id: null, error: { code: INVALID_REQUEST, message: `unsupported MCP-Protocol-Version (supported: ${SUPPORTED_PROTOCOL_VERSIONS.join(", ")})` } }, 400);
  }

  const rpcWaitCapS = mcpHttpRpcWaitCapS(opts.maxRpcWaitSeconds);
  // Single MCP tool calls wait at most rpcWaitCapS (default 45 s): lift Bun's 10 s idle timeout with margin.
  if (messages.some((m) => m && typeof m === "object" && (m as { method?: unknown }).method === "tools/call")) {
    server?.timeout?.(req, Math.ceil(rpcWaitCapS) + 30);
  }

  const callerAuth = opts.authorization !== undefined ? opts.authorization : req.headers.get("authorization");
  const callerBearer = bearerToken(callerAuth);

  const handler = createMcpHandler({
    // Never contacted over the network: the fetch below routes straight into the app.
    baseUrl: "http://127.0.0.1",
    readToken: () => callerBearer ?? opts.inboxToken(),
    agentName: opts.agentName,
    version: opts.version,
    maxRpcWaitSeconds: rpcWaitCapS,
    log: opts.log,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const inner = new Request(input, init);
      const headers = new Headers(inner.headers);
      if (host) headers.set("host", host);
      if (callerAuth) headers.set("authorization", callerAuth);
      return opts.appFetch(new Request(inner, { headers }));
    }) as typeof fetch,
  });
  // req.signal fires when the HTTP client disconnects or aborts: handle() links it to each call's own
  // AbortController, which reaches the in-process /wait long-poll, so no idle waiter outlives the client.
  const out = (await Promise.all(messages.map((m) => handler.handle(m, req.signal)))).filter((r): r is JsonRpcResponse => r !== null);
  if (req.signal.aborted) return new Response(null, { status: 499, headers: { "Cache-Control": "no-store", ...opts.headers } });

  const extra: Record<string, string> = {};
  const init = messages.findIndex((m) => m && typeof m === "object" && (m as { method?: unknown }).method === "initialize");
  const initResult = init >= 0 ? out.find((r) => r.id === (messages[init] as { id?: unknown }).id)?.result : undefined;
  const negotiated = initResult && typeof initResult === "object" ? (initResult as { protocolVersion?: unknown }).protocolVersion : undefined;
  if (typeof negotiated === "string") extra["MCP-Protocol-Version"] = negotiated;
  else if (requested !== null) extra["MCP-Protocol-Version"] = requested;

  if (out.length === 0) return new Response(null, { status: 202, headers: { "Cache-Control": "no-store", ...opts.headers, ...extra } });
  return json(batch ? out : out[0], 200, extra);
}
