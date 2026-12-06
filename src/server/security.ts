// Security boundaries for the SWIPEDECK server.
// - Host / Origin allowlist (DNS-rebinding and cross-site protection)
// - Per-session CSRF token (`X-SwipeDeck-Token`) on every mutating method
// - Canonical media path boundary (realpathSync + allowed roots + credential denylist)
// - Opaque media id registry (the client never sends file paths)
// - HTTP Range parsing for video playback

import { randomBytes, timingSafeEqual } from "node:crypto";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, extname, isAbsolute, normalize, sep } from "node:path";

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

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function isMutatingMethod(method: string): boolean {
  return MUTATING.has(method.toUpperCase());
}

/** Allowed hostnames = defaults + comma separated `SWIPEDECK_ALLOWED_HOSTS`. Lower-cased. */
export function buildAllowedHosts(extra: string | undefined = process.env.SWIPEDECK_ALLOWED_HOSTS): Set<string> {
  const hosts = new Set(DEFAULT_ALLOWED_HOSTS.map((h) => h.toLowerCase()));
  for (const raw of (extra ?? "").split(",")) {
    const h = raw.trim().toLowerCase();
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
// Media boundary
// ---------------------------------------------------------------------------

export interface MediaPolicy {
  /** Canonical (realpath'd) roots that media must live under. */
  roots: string[];
  /** Canonical directories that are always refused, even under an allowed root. */
  denied: string[];
}

/** Credential / config directories that must never be served (relative to $HOME). */
export const DENIED_HOME_DIRS = [".ssh", ".aws", ".claude", ".codex", ".gemini", ".config", ".gnupg", ".kube", ".docker"];

function canonicalOrNull(p: string): string | null {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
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
          `${home}/.orca`,
          `${home}/orca`,
          `${home}/Library/Application Support/orca`,
          tmpdir(),
        ]);
  const roots = [...new Set(rawRoots.map(canonicalOrNull).filter((r): r is string => r !== null))];
  const denied = DENIED_HOME_DIRS.map((d) => `${home}/${d}`);
  // Deny both the literal and canonical spellings.
  const deniedCanonical = denied.map((d) => canonicalOrNull(d)).filter((d): d is string => d !== null);
  return { roots, denied: [...new Set([...denied, ...deniedCanonical])] };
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

/**
 * Validate a filesystem path reported by Orca before it is registered as media.
 * Steps: absolute only -> no `..` segments -> realpathSync (resolves symlinks) ->
 * must be a regular file -> canonical path inside an allowed root -> not inside a denied dir ->
 * no dotfile segment named `.env*` -> allowed extension.
 */
export function checkMediaPath(rawPath: string, policy: MediaPolicy): PathCheck {
  if (typeof rawPath !== "string" || !rawPath) return { ok: false, reason: "empty" };
  if (rawPath.includes("\0")) return { ok: false, reason: "nul" };
  if (!isAbsolute(rawPath)) return { ok: false, reason: "not_absolute" };
  if (rawPath.split(/[\\/]/).includes("..")) return { ok: false, reason: "traversal" };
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
  if (!policy.roots.some((r) => isInside(real, r))) return { ok: false, reason: "outside_root" };
  if (policy.denied.some((d) => isInside(real, d))) return { ok: false, reason: "denied_dir" };
  const segments = real.split(sep);
  if (segments.some((s) => /^\.env(\..*)?$/i.test(s))) return { ok: false, reason: "dotenv" };
  if (!MEDIA_TYPES[extname(real).toLowerCase()]) return { ok: false, reason: "type" };
  return { ok: true, realPath: real, size: st.size };
}

export interface MediaEntry {
  id: string;
  realPath: string;
  name: string;
  mime: string;
  size: number;
}

/**
 * In-memory registry mapping opaque ids -> canonical file paths.
 * Ids are 128-bit random, minted by the server only.
 */
export class MediaRegistry {
  private byId = new Map<string, MediaEntry>();
  private byPath = new Map<string, string>();
  constructor(private policy: MediaPolicy) {}

  register(rawPath: string, name?: string): MediaEntry | null {
    const check = checkMediaPath(rawPath, this.policy);
    if (!check.ok) return null;
    const existing = this.byPath.get(check.realPath);
    if (existing) {
      const entry = this.byId.get(existing);
      if (entry) return entry;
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
    const check = checkMediaPath(entry.realPath, this.policy);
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
