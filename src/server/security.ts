// Security boundaries for the SWIPEDECK server.
// - Host / Origin allowlist (DNS-rebinding and cross-site protection)
// - Per-session CSRF token (`X-SwipeDeck-Token`) on every mutating method
// - Canonical media path boundary (realpathSync + allowed roots + credential denylist)
// - Opaque media id registry (the client never sends file paths)
// - HTTP Range parsing for video playback
// - Inbox auth boundary (`/api/inbox/*`): Host / Origin allowlist + `Authorization: Bearer <inbox token>`

import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, extname, isAbsolute, join, normalize, sep } from "node:path";
import { ALL_AGENT_TOKEN_SCOPES, type AgentTokenScope } from "../shared/agent-tokens";
import type { ConnectQrReachability } from "../shared/types";

export const CSRF_HEADER = "x-swipedeck-token";

export const DEFAULT_ALLOWED_HOSTS: readonly string[] = [
  "localhost",
  "127.0.0.1",
  "[::1]",
  "::1",
];

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase());
}

/**
 * Parses `SWIPEDECK_PUBLIC_URL` (or any candidate public origin) to a canonical `http(s)://host[:port]` origin.
 * Strips path/query/hash; rejects empty values, control chars, userinfo (`@`), and non-http(s) schemes.
 */
export function parsePublicUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  if (/^https?:\/\/[^/?#]*@/i.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (!parsed.hostname || parsed.origin === "null") return null;
  return parsed.origin;
}

/** Strict IPv4 parser returning 4 octets (0..255) without leading-zero ambiguity, or null. */
export function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.trim().split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    octets.push(n);
  }
  return octets as [number, number, number, number];
}

/** True when `host` is a Tailscale CGNAT IPv4 address (`100.64.0.0/10`, i.e. 100.64.0.0 – 100.127.255.255). */
export function isTailscaleCgnatIpv4(host: string): boolean {
  const octets = parseIpv4Octets(host);
  return octets !== null && octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127;
}

/** True when `host` is a Tailscale MagicDNS (`*.ts.net`) or CGNAT (`100.64.0.0/10`) host. */
export function isTailscaleHost(host: string): boolean {
  const clean = (hostnameFromHostHeader(host) ?? host.trim().toLowerCase()).replace(/\.$/, "");
  if (!clean) return false;
  if (clean.length > 7 && clean.endsWith(".ts.net")) return true;
  return isTailscaleCgnatIpv4(clean);
}

/** Classifies a canonical origin into `"tailscale"`, `"remote"`, or `"local_only"`. */
export function classifyConnectReachability(origin: string): { reachability: ConnectQrReachability; requiresTailscale: boolean } {
  let hostname = "";
  try {
    hostname = new URL(origin).hostname.toLowerCase();
  } catch {
    return { reachability: "local_only", requiresTailscale: true };
  }
  if (isLoopbackHost(hostname)) {
    return { reachability: "local_only", requiresTailscale: true };
  }
  if (isTailscaleHost(hostname)) {
    return { reachability: "tailscale", requiresTailscale: true };
  }
  return { reachability: "remote", requiresTailscale: false };
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function isMutatingMethod(method: string): boolean {
  return MUTATING.has(method.toUpperCase());
}

/** Adds a single hostname (stripping an optional `:port`) into `hosts`. */
function addNormalizedHost(hosts: Set<string>, raw: string): void {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return;
  const parsed = hostnameFromHostHeader(trimmed);
  hosts.add(parsed ?? trimmed);
}

/** Normalizes any iterable of allowed hosts (including `host:port` entries) and trusts a valid `publicUrl`'s host. */
export function normalizeAllowedHosts(entries: Iterable<string>, publicUrl?: string | null): Set<string> {
  const hosts = new Set<string>();
  for (const raw of entries) addNormalizedHost(hosts, raw);
  const origin = parsePublicUrl(publicUrl);
  if (origin) {
    const h = hostnameFromHostHeader(new URL(origin).host);
    if (h) hosts.add(h);
  }
  return hosts;
}

/** Allowed hostnames = defaults + comma separated `SWIPEDECK_ALLOWED_HOSTS` + valid `SWIPEDECK_PUBLIC_URL` host. Lower-cased. */
export function buildAllowedHosts(
  extra: string | undefined = process.env.SWIPEDECK_ALLOWED_HOSTS,
  publicUrl: string | undefined = extra === undefined ? process.env.SWIPEDECK_PUBLIC_URL : undefined,
): Set<string> {
  const hosts = new Set(DEFAULT_ALLOWED_HOSTS.map((h) => h.toLowerCase()));
  for (const raw of (extra ?? "").split(",")) {
    addNormalizedHost(hosts, raw);
  }
  const origin = parsePublicUrl(publicUrl);
  if (origin) {
    const h = hostnameFromHostHeader(new URL(origin).host);
    if (h) hosts.add(h);
  }
  return hosts;
}

/** Strips the port from a Host header value. Handles `[::1]:4177`. Returns lower-case. */
export function hostnameFromHostHeader(value: string | null): string | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (!v || /[\s/\\@]/.test(v)) return null;
  if (v.startsWith("[")) {
    const end = v.indexOf("]");
    if (end < 0) return null;
    const rest = v.slice(end + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return null;
    return v.slice(0, end + 1);
  }
  const parts = v.split(":");
  if (parts.length > 2) return null;
  if (parts.length === 2 && !/^\d{1,5}$/.test(parts[1] ?? "")) return null;
  return parts[0] || null;
}

export function isAllowedHost(hostHeader: string | null, allowed: Set<string>): boolean {
  const h = hostnameFromHostHeader(hostHeader);
  return h !== null && allowed.has(h);
}

/** Origin must be http(s)://<allowed host>[:port]. `null` origin string is rejected. */
export function isAllowedOrigin(origin: string | null, allowed: Set<string>): boolean {
  if (!origin) return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.pathname !== "/" && url.pathname !== "") return false;
  return allowed.has(url.hostname.toLowerCase());
}

export function mintToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function tokensEqual(expected: string, given: string | null | undefined): boolean {
  if (!given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export type GuardFailure = { status: number; code: string; error: string };

export const TOKEN_DEPRECATED_HEADER = "X-SwipeDeck-Token-Deprecated";

export type InboxPrincipal =
  | {
      kind: "agent_token";
      tokenId: string;
      agent: string;
      agentKey: string;
      scopes: ReadonlySet<AgentTokenScope>;
      isLegacyShared: false;
      viaGracePeriod: boolean;
    }
  | {
      kind: "legacy_shared";
      tokenId: null;
      agent: null;
      agentKey: null;
      scopes: ReadonlySet<AgentTokenScope>;
      isLegacyShared: true;
      viaGracePeriod: false;
    };

export type InboxGuardResult =
  | { ok: true; principal: InboxPrincipal }
  | { ok: false; failure: GuardFailure };

export interface AgentTokenVerifier {
  verify(rawToken: string): {
    tokenId: string;
    agent: string;
    agentKey: string;
    scopes: ReadonlySet<AgentTokenScope>;
    viaGracePeriod: boolean;
  } | null;
  isLegacySharedAllowed(): boolean;
}

const LEGACY_ALL_SCOPES: ReadonlySet<AgentTokenScope> = new Set(ALL_AGENT_TOKEN_SCOPES);

/**
 * Strict browser-only admin route guard (all methods including GET):
 * - Host allowlist (blocks DNS rebinding)
 * - Unconditionally refuses any `Authorization` header (`403 forbidden_auth`) so programmatic agent
 *   tokens can never read or mutate browser-only admin settings/tokens
 * - Requires allowlisted `Origin` or `Sec-Fetch-Site: same-origin`
 * - Requires the per-session CSRF token in `X-SwipeDeck-Token`
 */
export function guardBrowserAdminRequest(req: Request, allowed: Set<string>, sessionToken: string): GuardFailure | null {
  if (!isAllowedHost(req.headers.get("host"), allowed)) {
    return { status: 403, code: "bad_host", error: "Host is not allowed" };
  }
  if (req.headers.has("authorization")) {
    return { status: 403, code: "forbidden_auth", error: "Authorization header is not allowed on browser admin routes" };
  }
  const origin = req.headers.get("origin");
  if (origin !== null) {
    if (!isAllowedOrigin(origin, allowed)) {
      return { status: 403, code: "bad_origin", error: "Origin is not allowed" };
    }
  } else if (req.headers.get("sec-fetch-site") !== "same-origin") {
    return { status: 403, code: "bad_origin", error: "Browser admin requests require a same-origin Origin or Sec-Fetch-Site" };
  }
  if (!tokensEqual(sessionToken, req.headers.get(CSRF_HEADER))) {
    return { status: 403, code: "csrf", error: "Missing or invalid X-SwipeDeck-Token" };
  }
  return null;
}

/**
 * Request guard applied to every request:
 * - Host header must be allowlisted (blocks DNS rebinding).
 * - If an Origin header is present it must be allowlisted.
 * - Mutating methods additionally require an allowlisted Origin (or same-origin Sec-Fetch-Site)
 *   and the session CSRF token in `X-SwipeDeck-Token`.
 */
export function guardRequest(req: Request, allowed: Set<string>, sessionToken: string): GuardFailure | null {
  if (!isAllowedHost(req.headers.get("host"), allowed)) {
    return { status: 403, code: "bad_host", error: "Host is not allowed" };
  }
  const origin = req.headers.get("origin");
  if (origin !== null && !isAllowedOrigin(origin, allowed)) {
    return { status: 403, code: "bad_origin", error: "Origin is not allowed" };
  }
  if (isMutatingMethod(req.method)) {
    if (origin === null) {
      const site = req.headers.get("sec-fetch-site");
      if (site !== "same-origin") {
        return { status: 403, code: "bad_origin", error: "Mutating requests need a same-origin Origin" };
      }
    }
    if (!tokensEqual(sessionToken, req.headers.get(CSRF_HEADER))) {
      return { status: 403, code: "csrf", error: "Missing or invalid X-SwipeDeck-Token" };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Inbox auth boundary (programmatic agents: CLI, MCP bridge, CI, webhooks)
// ---------------------------------------------------------------------------

/**
 * `Authorization: Bearer <token>` (RFC 6750 b64token characters only). Anything else -> null.
 * The token itself is never logged or echoed.
 */
export function bearerToken(header: string | null): string | null {
  if (!header) return null;
  const m = /^Bearer +([A-Za-z0-9\-._~+/]+=*) *$/i.exec(header);
  return m ? m[1]! : null;
}

/**
 * Guard for `/api/inbox/*` only (browser routes keep guardRequest + the CSRF session token):
 * - Host must be allowlisted (blocks DNS rebinding, same as every route).
 * - An Origin header, when present, must be allowlisted. CLI / MCP HTTP clients send none; a hostile
 *   web page cannot add `Authorization` cross-origin without a CORS preflight, which is never granted.
 * - `Authorization: Bearer <inbox token>` is required on every method (GET included: asks can hold
 *   private context), compared in constant time. 401 for missing and wrong tokens alike.
 */
export function guardInboxRequest(req: Request, allowed: Set<string>, inboxToken: string): GuardFailure | null {
  const res = authenticateInboxRequest(req, allowed, { inboxToken });
  return res.ok ? null : res.failure;
}

/**
 * Authenticates `/api/inbox/*` and `/mcp` requests into an `InboxPrincipal`:
 * 1. Host allowlist (`403 bad_host`).
 * 2. Origin allowlist when present (`403 bad_origin`).
 * 3. `Authorization: Bearer <token>` extraction (`401 unauthorized`).
 * 4. Per-agent token verification first (constant-time full scan across stored hashes & active grace hashes).
 * 5. Legacy shared inbox token fallback only when allowed by policy (`allowLegacyShared`).
 * All rejection cases return the same `401 unauthorized` message (no token-existence oracle).
 */
export function authenticateInboxRequest(
  req: Request,
  allowed: Set<string>,
  opts: { inboxToken: string; agentTokens?: AgentTokenVerifier | null },
): InboxGuardResult {
  if (!isAllowedHost(req.headers.get("host"), allowed)) {
    return { ok: false, failure: { status: 403, code: "bad_host", error: "Host is not allowed" } };
  }
  const origin = req.headers.get("origin");
  if (origin !== null && !isAllowedOrigin(origin, allowed)) {
    return { ok: false, failure: { status: 403, code: "bad_origin", error: "Origin is not allowed" } };
  }
  const raw = bearerToken(req.headers.get("authorization"));
  if (!raw) {
    return {
      ok: false,
      failure: {
        status: 401,
        code: "unauthorized",
        error: "Missing or invalid Authorization: Bearer <token>",
      },
    };
  }
  if (opts.agentTokens) {
    const match = opts.agentTokens.verify(raw);
    if (match) {
      return {
        ok: true,
        principal: {
          kind: "agent_token",
          tokenId: match.tokenId,
          agent: match.agent,
          agentKey: match.agentKey,
          scopes: match.scopes,
          isLegacyShared: false,
          viaGracePeriod: match.viaGracePeriod,
        },
      };
    }
  }
  const legacyAllowed = opts.agentTokens ? opts.agentTokens.isLegacySharedAllowed() : true;
  if (legacyAllowed && opts.inboxToken && tokensEqual(opts.inboxToken, raw)) {
    return {
      ok: true,
      principal: {
        kind: "legacy_shared",
        tokenId: null,
        agent: null,
        agentKey: null,
        scopes: LEGACY_ALL_SCOPES,
        isLegacyShared: true,
        viaGracePeriod: false,
      },
    };
  }
  return {
    ok: false,
    failure: {
      status: 401,
      code: "unauthorized",
      error: "Missing or invalid Authorization: Bearer <token>",
    },
  };
}

/**
 * A file SWIPEDECK writes (inbox store, inbox token): absolute, no `..`, and never inside the
 * credential directories media is refused from (DENIED_HOME_DIRS).
 */
export function checkStatePath(p: string, what: string, home = homedir()): string {
  if (!p || p.includes("\0")) throw new Error(`${what}: empty path`);
  if (!isAbsolute(p)) throw new Error(`${what}: path must be absolute`);
  if (p.split(/[\\/]/).includes("..")) throw new Error(`${what}: path must not contain ..`);
  const lower = p.toLowerCase();
  for (const d of DENIED_HOME_DIRS) {
    const dir = join(home, d).toLowerCase();
    if (lower === dir || lower.startsWith(dir + sep)) throw new Error(`${what}: path is inside a credential directory`);
  }
  return p;
}

/**
 * SWIPEDECK's own state directory: SWIPEDECK_DATA_DIR, else ~/.swipedeck. A script anywhere under this
 * repository's tests/ that would end up in the owner's real directory fails here instead of reading or
 * writing it. Only that folder counts, so an install below some other "tests" folder still starts.
 */
export function resolveDataDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const raw = env.SWIPEDECK_DATA_DIR?.trim();
  if (raw) return raw;
  if (home === homedir() && Bun.main.startsWith(normalize(join(import.meta.dir, "../../tests/")))) {
    throw new Error("a test must not use the real ~/.swipedeck: import tests/isolate-data-dir.ts first");
  }
  return join(home, ".swipedeck");
}

/** Inbox tokens are minted with 32 random bytes (256 bits), like the session token. */
export const INBOX_TOKEN_BYTES = 32;
/** A token supplied through SWIPEDECK_INBOX_TOKEN must be at least this long (a minted one is 43). */
export const INBOX_TOKEN_MIN_CHARS = 32;

/**
 * Validates a token from SWIPEDECK_INBOX_TOKEN or the inbox token file: at least
 * INBOX_TOKEN_MIN_CHARS characters, no whitespace or control characters. Returns an error message
 * (never containing the token) or null.
 */
export function checkInboxTokenValue(token: string, label = "SWIPEDECK_INBOX_TOKEN"): string | null {
  if (/[\s\u0000-\u001F\u007F]/.test(token)) return `${label} must not contain whitespace or control characters`;
  if (token.length < INBOX_TOKEN_MIN_CHARS) return `${label} must be at least ${INBOX_TOKEN_MIN_CHARS} characters (use \`swipedeck token\` or the minted ~/.swipedeck/inbox-token instead)`;
  return null;
}

export interface InboxTokenSource {
  token: string;
  source: "option" | "env" | "file";
  /** Token file path (source "file"). */
  path?: string;
  /** True when this call minted the file. */
  created?: boolean;
}

/**
 * Inbox token, in priority order: `opts.token` -> SWIPEDECK_INBOX_TOKEN (validated: 32+ chars, no
 * whitespace / control characters; an invalid one throws instead of silently weakening auth) -> the token file
 * (`opts.path` -> SWIPEDECK_INBOX_TOKEN_FILE -> <data dir>/inbox-token, i.e. ~/.swipedeck/inbox-token).
 * A missing file is minted (256-bit, 0600, parent 0700) with an exclusive hard-link create, so two
 * servers starting at once agree on one token. A symlinked, non-regular, or weak token file is refused.
 */
export function resolveInboxToken(opts: { token?: string; path?: string } = {}, env: NodeJS.ProcessEnv = process.env): InboxTokenSource {
  if (opts.token) return { token: opts.token, source: "option" };
  const fromEnv = env.SWIPEDECK_INBOX_TOKEN?.trim();
  if (fromEnv) {
    const problem = checkInboxTokenValue(fromEnv);
    if (problem) throw new Error(problem);
    return { token: fromEnv, source: "env" };
  }
  const path = checkStatePath(opts.path ?? (env.SWIPEDECK_INBOX_TOKEN_FILE?.trim() || join(resolveDataDir(env), "inbox-token")), "inbox token file");
  const readExisting = (): string | null => {
    if (!existsSync(path)) return null;
    const st = lstatSync(path);
    if (st.isSymbolicLink() || !st.isFile()) throw new Error("inbox token file must be a regular file (not a symlink)");
    if ((st.mode & 0o077) !== 0) chmodSync(path, 0o600);
    const t = readFileSync(path, "utf8").trim();
    if (!t) return null;
    const problem = checkInboxTokenValue(t, "inbox token file");
    if (problem) throw new Error(problem);
    return t;
  };
  const existing = readExisting();
  if (existing) return { token: existing, source: "file", path };
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const token = mintToken(INBOX_TOKEN_BYTES);
  const tmp = join(dir, `.inbox-token.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, token + "\n", { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    // An empty existing file is replaced; otherwise linkSync fails with EEXIST when another process won.
    if (existsSync(path) && readFileSync(path, "utf8").trim() === "") rmSync(path, { force: true });
    try {
      linkSync(tmp, path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const other = readExisting();
      if (other) return { token: other, source: "file", path };
      throw e;
    }
  } finally {
    rmSync(tmp, { force: true });
  }
  return { token, source: "file", path, created: true };
}

// ---------------------------------------------------------------------------
// Media boundary
// ---------------------------------------------------------------------------

export interface MediaPolicy {
  /** Canonical (realpath'd) roots that media must live under. */
  roots: string[];
  /** Canonical directories that are always refused, even under an allowed root. */
  denied: string[];
  /** Home directory associated with this policy (used for scoped ~/.orca checks). */
  home?: string;
}

/** Credential / config directories that must never be served (relative to $HOME). */
export const DENIED_HOME_DIRS = [".ssh", ".aws", ".claude", ".codex", ".gemini", ".config", ".gnupg", ".kube", ".docker"];

/** Extra home-relative paths denied for media delivery (separate from DENIED_HOME_DIRS so checkStatePath still permits ~/.swipedeck). */
const MEDIA_EXTRA_DENIED_HOME_ENTRIES = [
  ".swipedeck",
  ".netrc",
  ".npmrc",
  ".git-credentials",
  "Library/Keychains",
];

/** Subdirectories under `~/.orca/bots/<bot>/` allowed for deliverables & memory docs (never `.json` or dotfiles). */
export const ORCA_ALLOWED_BOT_SUBDIRS: ReadonlySet<string> = new Set([
  "memory",
  "work",
  "scratch",
  "tmp",
  "artifacts",
  "outputs",
  "deliverables",
]);

function canonicalOrNull(p: string): string | null {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

/**
 * Least-privilege scope gate for files residing inside `~/.orca`:
 * - Paths outside `~/.orca` pass through unchanged (normal policy roots & denylists apply).
 * - Inside `~/.orca`, ONLY `~/.orca/bots/<bot>/` is reachable (never `~/.orca/config.json`,
 *   `~/.orca/bot-tool-credentials/`, `~/.orca/linear-tokens/`, `~/.orca/google/`, `~/.orca/sessions/`, etc.).
 * - Inside `~/.orca/bots/<bot>/`:
 *   - No dot-prefixed segments (blocks `.claude`, `.agents`, `.git`, `.env*`, `.ssh`, hidden files).
 *   - Never `.json` (blocks `bot.json` and any config/state JSON).
 *   - Only `memory/**`, `{work,scratch,tmp,artifacts,outputs,deliverables}/**`, or top-level `*.md`.
 */
export function checkDotOrcaScope(
  realPath: string,
  home: string,
  ext: string,
): { ok: true } | { ok: false; reason: "denied_orca_scope" | "denied_dot_segment" } {
  const literalOrca = join(home, ".orca");
  const canonicalOrca = canonicalOrNull(literalOrca);
  let matchedRoot: string | null = null;
  if (canonicalOrca && isInside(realPath, canonicalOrca)) {
    matchedRoot = canonicalOrca;
  } else if (isInside(realPath, literalOrca)) {
    matchedRoot = literalOrca;
  }
  if (!matchedRoot) return { ok: true };

  const trimmedRoot = matchedRoot.replace(/[\\/]+$/, "");
  const relRaw = realPath.slice(trimmedRoot.length).replace(/^[\\/]+/, "");
  const segments = relRaw.split(/[\\/]/).filter(Boolean);
  // Require at least: bots / <bot> / <file-or-subdir>
  if (segments.length < 3) return { ok: false, reason: "denied_orca_scope" };
  if (segments[0]!.toLowerCase() !== "bots") return { ok: false, reason: "denied_orca_scope" };

  const botName = segments[1]!;
  if (!botName || botName.startsWith(".")) return { ok: false, reason: "denied_dot_segment" };

  const rest = segments.slice(2);
  if (rest.some((s) => s.startsWith("."))) return { ok: false, reason: "denied_dot_segment" };

  const lowerExt = ext.toLowerCase();
  if (lowerExt === ".json") return { ok: false, reason: "denied_orca_scope" };

  // Safe top-level bot Markdown documents (e.g. MEMORY.md, SOUL.md, AGENTS.md)
  if (rest.length === 1) {
    return lowerExt === ".md" ? { ok: true } : { ok: false, reason: "denied_orca_scope" };
  }

  // Safe bot subdirectories (memory/**, work/**, scratch/**, tmp/**, ...)
  if (ORCA_ALLOWED_BOT_SUBDIRS.has(rest[0]!.toLowerCase())) {
    return { ok: true };
  }

  return { ok: false, reason: "denied_orca_scope" };
}

/**
 * Build the media policy.
 * Roots come from `SWIPEDECK_MEDIA_ROOTS` (path-delimiter separated) or the defaults below,
 * which are the places Orca bots write deliverables to. Missing roots are skipped.
 */
export function buildMediaPolicy(opts: { home?: string; roots?: string[] } = {}): MediaPolicy {
  const home = opts.home ?? homedir();
  const envRoots = (process.env.SWIPEDECK_MEDIA_ROOTS ?? "")
    .split(delimiter)
    .map((s) => s.trim())
    .filter(Boolean);
  const rawRoots =
    opts.roots ??
    (envRoots.length
      ? envRoots
      : [
          `${home}/.orca/bots`,
          `${home}/orca`,
          `${home}/Library/Application Support/orca`,
          tmpdir(),
        ]);
  const roots = [...new Set(rawRoots.map(canonicalOrNull).filter((r): r is string => r !== null))];
  const denied = [...DENIED_HOME_DIRS, ...MEDIA_EXTRA_DENIED_HOME_ENTRIES].map((d) => `${home}/${d}`);
  // Deny both the literal and canonical spellings.
  const deniedCanonical = denied.map((d) => canonicalOrNull(d)).filter((d): d is string => d !== null);
  return { roots, denied: [...new Set([...denied, ...deniedCanonical])], home };
}

const CASE_INSENSITIVE_FS = process.platform === "win32" || process.platform === "darwin";

export function isInside(child: string, parent: string, caseInsensitive = CASE_INSENSITIVE_FS): boolean {
  const c = caseInsensitive ? child.toLowerCase() : child;
  const p = (caseInsensitive ? parent.toLowerCase() : parent).replace(/[\\/]+$/, "");
  return c === p || c.startsWith(p + sep);
}

export type PathCheck = { ok: true; realPath: string; size: number } | { ok: false; reason: string };

/** Mime types we are willing to stream. Anything else is refused. */
export const MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".opus": "audio/opus",
  ".flac": "audio/flac",
  ".weba": "audio/webm",
  ".pdf": "application/pdf",
};

export const MAX_MEDIA_REGISTRY_ENTRIES = 1024;
export const MAX_MEDIA_FILE_BYTES = 100 * 1024 * 1024;

/**
 * Validate a filesystem path reported by Orca before it is registered as media.
 * Steps: absolute only -> no `..` segments -> realpathSync (resolves symlinks) ->
 * must be a regular file -> size within cap -> canonical path inside an allowed root ->
 * not inside a denied dir -> no dotfile segment named `.env*` -> allowed extension.
 */
export function checkMediaPath(rawPath: string, policy: MediaPolicy, maxBytes = MAX_MEDIA_FILE_BYTES): PathCheck {
  if (typeof rawPath !== "string" || !rawPath) return { ok: false, reason: "empty" };
  if (rawPath.includes("\0") || /%00/i.test(rawPath)) return { ok: false, reason: "nul" };
  if (!isAbsolute(rawPath)) return { ok: false, reason: "not_absolute" };
  if (rawPath.split(/[\\/]/).some((s) => /^(?:\.|%2e|%252e){2}$/i.test(s))) return { ok: false, reason: "traversal" };
  let real: string;
  try {
    real = realpathSync(normalize(rawPath));
  } catch {
    return { ok: false, reason: "missing" };
  }
  let st;
  try {
    st = statSync(real);
  } catch {
    return { ok: false, reason: "missing" };
  }
  if (!st.isFile()) return { ok: false, reason: "not_file" };
  if (st.size > maxBytes) return { ok: false, reason: "too_large" };
  if (!policy.roots.some((r) => isInside(real, r))) return { ok: false, reason: "outside_root" };
  if (policy.denied.some((d) => isInside(real, d))) return { ok: false, reason: "denied_dir" };
  const ext = extname(real).toLowerCase();
  const orcaCheck = checkDotOrcaScope(real, policy.home ?? homedir(), ext);
  if (!orcaCheck.ok) return orcaCheck;
  const segments = real.split(sep);
  if (segments.some((s) => /^\.env(\..*)?$/i.test(s))) return { ok: false, reason: "dotenv" };
  if (!MEDIA_TYPES[ext]) return { ok: false, reason: "type" };
  return { ok: true, realPath: real, size: st.size };
}

export interface MediaEntry {
  id: string;
  realPath: string;
  name: string;
  mime: string;
  size: number;
}

export interface MediaRegistryOptions {
  maxEntries?: number;
  maxBytes?: number;
}

/**
 * In-memory bounded registry mapping opaque ids -> canonical file paths.
 * Ids are 128-bit random, minted by the server only; evicts oldest entries beyond maxEntries.
 */
export class MediaRegistry {
  private byId = new Map<string, MediaEntry>();
  private byPath = new Map<string, string>();
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  constructor(private policy: MediaPolicy, opts: MediaRegistryOptions = {}) {
    this.maxEntries = Math.max(1, Math.floor(opts.maxEntries ?? MAX_MEDIA_REGISTRY_ENTRIES));
    this.maxBytes = Math.max(1, Math.floor(opts.maxBytes ?? MAX_MEDIA_FILE_BYTES));
  }

  register(rawPath: string, name?: string): MediaEntry | null {
    const check = checkMediaPath(rawPath, this.policy, this.maxBytes);
    if (!check.ok) return null;
    const existing = this.byPath.get(check.realPath);
    if (existing) {
      const entry = this.byId.get(existing);
      if (entry) {
        // Refresh insertion order so active media is not evicted prematurely.
        this.byId.delete(existing);
        this.byId.set(existing, entry);
        return entry;
      }
    }
    while (this.byId.size >= this.maxEntries) {
      const oldestId = this.byId.keys().next().value;
      if (oldestId === undefined) break;
      const oldest = this.byId.get(oldestId);
      this.byId.delete(oldestId);
      if (oldest) this.byPath.delete(oldest.realPath);
    }
    const id = randomBytes(16).toString("hex");
    const entry: MediaEntry = {
      id,
      realPath: check.realPath,
      name: name || basename(check.realPath),
      mime: MEDIA_TYPES[extname(check.realPath).toLowerCase()] ?? "application/octet-stream",
      size: check.size,
    };
    this.byId.set(id, entry);
    this.byPath.set(check.realPath, id);
    return entry;
  }

  /** Re-validates the canonical path at serve time (guards against swaps after registration). */
  resolve(id: string): MediaEntry | null {
    if (!/^[0-9a-f]{32}$/.test(id)) return null;
    const entry = this.byId.get(id);
    if (!entry) return null;
    try {
      if (lstatSync(entry.realPath).isSymbolicLink()) return null;
    } catch {
      return null;
    }
    const check = checkMediaPath(entry.realPath, this.policy, this.maxBytes);
    if (!check.ok || check.realPath !== entry.realPath) return null;
    return { ...entry, size: check.size };
  }

  get size(): number {
    return this.byId.size;
  }
}

export type ByteRange = { start: number; end: number };

/**
 * Parse a single `Range: bytes=a-b` header. Returns:
 *  - null when there is no (usable) Range header -> serve 200 full body
 *  - "unsatisfiable" -> 416
 *  - a range -> 206
 * Multi-range requests are answered with the full body (allowed by RFC 9110).
 */
export function parseRange(header: string | null, size: number): ByteRange | null | "unsatisfiable" {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  const [, a, b] = m;
  if (a === "" && b === "") return null;
  if (size === 0) return "unsatisfiable";
  let start: number;
  let end: number;
  if (a === "") {
    const suffix = Number(b);
    if (suffix === 0) return "unsatisfiable";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(a);
    end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return "unsatisfiable";
  return { start, end };
}

export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=(self)",
};

export const PAGE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";

export const SESSION_COOKIE_NAME = "swipedeck_session";

/** Extracts a named cookie value from a raw HTTP Cookie header (exact name match). */
export function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    if (part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return null;
}

/** Error thrown by readBoundedBytes when a request body exceeds its per-route byte cap. */
export class BodyTooLargeError extends Error {
  readonly code = "too_large" as const;
  readonly status = 413 as const;
  constructor(message = "body too large") {
    super(message);
  }
}

/**
 * Reads a Request body with a strict streaming byte cap. Cancels the underlying ReadableStream
 * immediately when accumulated bytes exceed `maxBytes` so chunked / lying-Content-Length requests
 * cannot buffer up to Bun's global 70 MiB body limit in RAM.
 */
export async function readBoundedBytes(req: Request, maxBytes: number): Promise<Uint8Array> {
  const limit = Math.max(0, Math.floor(maxBytes));
  const clRaw = req.headers.get("content-length");
  if (clRaw !== null && clRaw.trim() !== "") {
    const cl = Number(clRaw);
    if (Number.isFinite(cl) && cl > limit) {
      try {
        await req.body?.cancel();
      } catch {
        /* ignore cancel error */
      }
      throw new BodyTooLargeError();
    }
  }
  const body = req.body;
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > limit) {
        try {
          await reader.cancel();
        } catch {
          /* ignore cancel error */
        }
        throw new BodyTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore release error */
    }
  }
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
