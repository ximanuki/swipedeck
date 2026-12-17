// Safe server-side extraction, validation, bounded LRU registration, and TOCTOU-safe
// resolution for local media/document attachments referenced in Bot (`role: "agent"`) chat replies.
//
// Security boundaries:
// - Strict allowed-root containment via fs.realpathSync at BOTH extraction and serve time (TOCTOU).
// - Never permits filesystem root ("/") as an allowed root.
// - Explicit denylist for system regions (/etc, /private/etc, /System, /Library, /var, /proc, ...),
//   credential/config home dirs (~/.ssh, ~/.gnupg, ~/.aws, ~/.config, ~/.kube, Keychains, ...),
//   and sensitive filenames/dirs (.env*, *.pem, *.key, *.p12, *.pfx, id_rsa*, id_ed25519*,
//   credentials*, secrets*, token*, .netrc, .npmrc, .git-credentials).
// - Strict allowlist of extensions (.png, .jpg, .jpeg, .webp, .pdf, .txt, .md, .json) verified by
//   magic bytes or fatal UTF-8 + zero-NUL checks. SVG, HTML, XML, scripts, and executables are refused.
// - Opaque 128-bit random hex IDs; raw filesystem paths never leave the server.
// - Bounded per-message attachment count and bounded LRU registry eviction.

import { randomBytes } from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, extname, isAbsolute, normalize, parse, sep } from "node:path";
import {
  CHAT_ATTACH_ID_RE,
  CHAT_ATTACH_IMAGE_MAX_BYTES,
  CHAT_ATTACH_MAX_COUNT,
  CHAT_ATTACH_PDF_MAX_BYTES,
  CHAT_ATTACH_TEXT_MAX_BYTES,
  CHAT_TEXT_MAX,
  type ChatAttachment,
  type ChatAttachmentKind,
} from "../shared/agent-chat";
import {
  attachmentView,
  sanitizeAttachmentName,
  type AttachmentResolver,
  type ResolvedChatAttachment,
} from "./chat-attachments";
import { isInside, type MediaPolicy } from "./security";

export const BOT_REPLY_REGISTRY_MAX_ENTRIES = 512;
export const BOT_REPLY_MAX_PER_MESSAGE = CHAT_ATTACH_MAX_COUNT;

interface ReplyFormatSpec {
  ext: string;
  mime: string;
  kind: ChatAttachmentKind;
  maxBytes: number;
}

const ALLOWED_REPLY_FORMATS: Record<string, ReplyFormatSpec> = {
  ".png": { ext: ".png", mime: "image/png", kind: "image", maxBytes: CHAT_ATTACH_IMAGE_MAX_BYTES },
  ".jpg": { ext: ".jpg", mime: "image/jpeg", kind: "image", maxBytes: CHAT_ATTACH_IMAGE_MAX_BYTES },
  ".jpeg": { ext: ".jpg", mime: "image/jpeg", kind: "image", maxBytes: CHAT_ATTACH_IMAGE_MAX_BYTES },
  ".webp": { ext: ".webp", mime: "image/webp", kind: "image", maxBytes: CHAT_ATTACH_IMAGE_MAX_BYTES },
  ".pdf": { ext: ".pdf", mime: "application/pdf", kind: "pdf", maxBytes: CHAT_ATTACH_PDF_MAX_BYTES },
  ".txt": { ext: ".txt", mime: "text/plain", kind: "text", maxBytes: CHAT_ATTACH_TEXT_MAX_BYTES },
  ".md": { ext: ".md", mime: "text/markdown", kind: "text", maxBytes: CHAT_ATTACH_TEXT_MAX_BYTES },
  ".json": { ext: ".json", mime: "application/json", kind: "text", maxBytes: CHAT_ATTACH_TEXT_MAX_BYTES },
};

const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

/** Unconditionally denied system regions (top-level). */
const ALWAYS_DENIED_SYSTEM_DIRS = [
  "/etc",
  "/private/etc",
  "/System",
  "/Library",
  "/proc",
  "/sys",
  "/dev",
  "/sbin",
  "/usr/sbin",
  "/root",
];

/** /var regions are denied except when a caller's configured tmpdir itself lives under /var (macOS /private/var/folders/.../T). */
const VAR_DENIED_SYSTEM_DIRS = ["/var", "/private/var"];

/** Sensitive home-relative directories and files denied unconditionally. */
const DENIED_HOME_ENTRIES = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".config",
  ".kube",
  ".docker",
  ".claude",
  ".codex",
  ".gemini",
  ".netrc",
  ".npmrc",
  ".git-credentials",
  "Library/Keychains",
];

/** Exact path segment names denied anywhere in the resolved or raw path (case-insensitive). */
const DENIED_EXACT_SEGMENTS = new Set([
  ".git",
  ".ssh",
  ".gnupg",
  ".aws",
  ".config",
  ".kube",
  ".docker",
  ".claude",
  ".codex",
  ".gemini",
  ".netrc",
  ".npmrc",
  ".git-credentials",
  "keychains",
  "auth.json",
  "settings.json",
  "mcp.json",
  "mcp_config.json",
  "bot.json",
  "config.json",
  "credentials.json",
  "secret.json",
  "secrets.json",
  "cline_mcp_settings.json",
  "claude_desktop_config.json",
  "inbox.json",
  "history.json",
  "rail-prefs.json",
]);

/** Regex patterns denied for any path segment (filename or parent directory). */
const DENIED_SEGMENT_PATTERNS: readonly RegExp[] = [
  /^\.env(?:\.|$)/i,
  /\.(?:pem|key|p12|pfx)(?:\.|$)/i,
  /^id_(?:rsa|ed25519|ecdsa|dsa)(?:[._-]|$)/i,
  /^(?:credentials|secrets?|token)/i,
];

function canonicalOrNull(p: string): string | null {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

function isFilesystemRoot(p: string): boolean {
  const norm = normalize(p);
  const parsed = parse(norm);
  return norm === parsed.root || norm === "" || norm === "/";
}

function isDeniedSegment(seg: string): boolean {
  if (!seg) return false;
  const lower = seg.toLowerCase();
  if (DENIED_EXACT_SEGMENTS.has(lower)) return true;
  return DENIED_SEGMENT_PATTERNS.some((re) => re.test(seg));
}

function validateFileContent(realPath: string, spec: ReplyFormatSpec): { ok: true; size: number } | { ok: false; reason: string } {
  let fd = -1;
  try {
    fd = openSync(realPath, "r");
    const st = fstatSync(fd);
    if (!st.isFile()) return { ok: false, reason: "not_file" };
    if (st.size === 0) return { ok: false, reason: "empty" };
    if (st.size > spec.maxBytes) return { ok: false, reason: "too_large" };

    if (spec.kind === "text") {
      const bytes = readFileSync(fd);
      if (bytes.byteLength === 0) return { ok: false, reason: "empty" };
      if (bytes.byteLength > spec.maxBytes) return { ok: false, reason: "too_large" };
      for (let i = 0; i < bytes.byteLength; i++) {
        if (bytes[i] === 0x00) return { ok: false, reason: "invalid_content" };
      }
      try {
        UTF8_DECODER.decode(bytes);
      } catch {
        return { ok: false, reason: "invalid_content" };
      }
      return { ok: true, size: bytes.byteLength };
    }

    const head = new Uint8Array(16);
    const n = readSync(fd, head, 0, head.byteLength, 0);
    if (spec.ext === ".png") {
      if (n < PNG_MAGIC.byteLength || !PNG_MAGIC.every((b, i) => head[i] === b)) {
        return { ok: false, reason: "invalid_content" };
      }
    } else if (spec.ext === ".jpg") {
      if (n < 3 || head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) {
        return { ok: false, reason: "invalid_content" };
      }
    } else if (spec.ext === ".webp") {
      const isRiff = n >= 12 && head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46;
      const isWebp = n >= 12 && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50;
      if (!isRiff || !isWebp) {
        return { ok: false, reason: "invalid_content" };
      }
    } else if (spec.ext === ".pdf") {
      const start = n >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf ? 3 : 0;
      const okPdf =
        n >= start + 5 &&
        head[start] === 0x25 &&
        head[start + 1] === 0x50 &&
        head[start + 2] === 0x44 &&
        head[start + 3] === 0x46 &&
        head[start + 4] === 0x2d;
      if (!okPdf) {
        return { ok: false, reason: "invalid_content" };
      }
    }
    return { ok: true, size: st.size };
  } catch {
    return { ok: false, reason: "unreadable" };
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

export type BotReplyPathCheck =
  | { ok: true; realPath: string; size: number; spec: ReplyFormatSpec; safeName: string }
  | { ok: false; reason: string };

export interface BotReplyPathCheckOptions {
  home?: string;
  tempDir?: string;
}

/**
 * Strictly validates a local file path candidate for Bot reply attachment serving:
 * - Absolute path only, no NUL/control characters, no `..` traversal segments.
 * - Full symlink resolution via `realpathSync`; must be a regular file.
 * - Must reside inside a non-root canonical root in `policy.roots`.
 * - Must not reside in system dirs (/etc, /System, /Library, /var, /proc, ...),
 *   home credential dirs (~/.ssh, ~/.aws, Keychains, ...), or sensitive filename/dir patterns.
 * - Extension must be in the strict allowlist AND content must pass magic-byte / UTF-8 validation.
 */
export function checkBotReplyAttachmentPath(
  rawPath: string,
  policy: MediaPolicy,
  opts: BotReplyPathCheckOptions = {},
): BotReplyPathCheck {
  if (typeof rawPath !== "string" || !rawPath) return { ok: false, reason: "empty" };
  if (/[\x00-\x1F\x7F]/.test(rawPath)) return { ok: false, reason: "control_char" };
  if (!isAbsolute(rawPath)) return { ok: false, reason: "not_absolute" };
  const rawSegments = rawPath.split(/[\\/]/);
  if (rawSegments.includes("..")) return { ok: false, reason: "traversal" };
  if (rawSegments.some(isDeniedSegment)) return { ok: false, reason: "denied_segment" };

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

  // Never allow filesystem root ("/") to act as a wildcard allowlist.
  const safeRoots = policy.roots.filter((r) => typeof r === "string" && r.length > 0 && !isFilesystemRoot(r));
  if (!safeRoots.some((r) => isInside(real, r))) return { ok: false, reason: "outside_root" };

  // Check policy-level denied directories.
  if (policy.denied.some((d) => isInside(real, d))) return { ok: false, reason: "denied_dir" };

  // Check unconditional system directories.
  for (const sysDir of ALWAYS_DENIED_SYSTEM_DIRS) {
    if (isInside(real, sysDir) || isInside(rawPath, sysDir)) {
      return { ok: false, reason: "denied_system" };
    }
  }

  // Check /var and /private/var (exempt ONLY paths inside the host's canonical tmpdir when tmpdir lives in /var).
  const canonicalTmp = canonicalOrNull(opts.tempDir ?? tmpdir());
  const inVarTmp = canonicalTmp !== null && isInside(real, canonicalTmp);
  if (!inVarTmp) {
    for (const varDir of VAR_DENIED_SYSTEM_DIRS) {
      if (isInside(real, varDir) || isInside(rawPath, varDir)) {
        return { ok: false, reason: "denied_system" };
      }
    }
  }

  // Check home credential entries (both literal and canonical).
  const home = opts.home ?? homedir();
  for (const rel of DENIED_HOME_ENTRIES) {
    const literal = `${home}/${rel}`;
    if (isInside(real, literal)) return { ok: false, reason: "denied_home" };
    const canon = canonicalOrNull(literal);
    if (canon && isInside(real, canon)) return { ok: false, reason: "denied_home" };
  }

  // Check every resolved path segment against sensitive directory & filename denylists.
  const realSegments = real.split(/[\\/]/).filter(Boolean);
  if (realSegments.some(isDeniedSegment)) return { ok: false, reason: "denied_segment" };

  // Extension allowlist on the canonical resolved file.
  const ext = extname(real).toLowerCase();
  const spec = ALLOWED_REPLY_FORMATS[ext];
  if (!spec) return { ok: false, reason: "type" };

  if (st.size === 0) return { ok: false, reason: "empty" };
  if (st.size > spec.maxBytes) return { ok: false, reason: "too_large" };

  const content = validateFileContent(real, spec);
  if (!content.ok) return content;

  const safeName = sanitizeAttachmentName(basename(real), spec.ext);
  return { ok: true, realPath: real, size: content.size, spec, safeName };
}

interface StoredReplyEntry {
  id: string;
  realPath: string;
  name: string;
  mime: string;
  kind: ChatAttachmentKind;
  ext: string;
  size: number;
  createdAt: number;
  lastAccessedAt: number;
}

export interface BotReplyAttachmentRegistryOptions {
  maxEntries?: number;
  now?: () => number;
  home?: string;
  tempDir?: string;
}

/**
 * Bounded in-memory LRU registry mapping opaque 32-hex IDs -> canonical local file paths
 * extracted from Bot replies. Re-validates full security boundaries & content at serve time (TOCTOU).
 */
export class BotReplyAttachmentRegistry implements AttachmentResolver {
  private readonly byId = new Map<string, StoredReplyEntry>();
  private readonly byPath = new Map<string, string>();
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly pathOpts: BotReplyPathCheckOptions;

  constructor(private readonly policy: MediaPolicy, opts: BotReplyAttachmentRegistryOptions = {}) {
    this.maxEntries = Math.max(1, Math.floor(opts.maxEntries ?? BOT_REPLY_REGISTRY_MAX_ENTRIES));
    this.now = opts.now ?? Date.now;
    this.pathOpts = { home: opts.home, tempDir: opts.tempDir };
  }

  get size(): number {
    return this.byId.size;
  }

  private touch(id: string, entry: StoredReplyEntry): void {
    entry.lastAccessedAt = this.now();
    this.byId.delete(id);
    this.byId.set(id, entry);
  }

  private evict(id: string): void {
    const entry = this.byId.get(id);
    if (!entry) return;
    this.byId.delete(id);
    if (this.byPath.get(entry.realPath) === id) {
      this.byPath.delete(entry.realPath);
    }
  }

  /** Looks up an already-registered canonical path without inserting a new entry. */
  findExisting(rawPath: string): ResolvedChatAttachment | null {
    const check = checkBotReplyAttachmentPath(rawPath, this.policy, this.pathOpts);
    if (!check.ok) return null;
    const existingId = this.byPath.get(check.realPath);
    if (!existingId) return null;
    const existing = this.byId.get(existingId);
    if (!existing) return null;
    return { ...existing, size: check.size, referenced: true };
  }

  register(rawPath: string): ResolvedChatAttachment | null {
    const check = checkBotReplyAttachmentPath(rawPath, this.policy, this.pathOpts);
    if (!check.ok) return null;

    const existingId = this.byPath.get(check.realPath);
    if (existingId) {
      const existing = this.byId.get(existingId);
      if (existing) {
        existing.size = check.size;
        existing.name = check.safeName;
        existing.mime = check.spec.mime;
        existing.kind = check.spec.kind;
        existing.ext = check.spec.ext;
        this.touch(existingId, existing);
        return { ...existing, referenced: true };
      }
      this.byPath.delete(check.realPath);
    }

    while (this.byId.size >= this.maxEntries) {
      const oldest = this.byId.keys().next().value;
      if (oldest === undefined) break;
      this.evict(oldest);
    }

    const ts = this.now();
    const id = randomBytes(16).toString("hex");
    const entry: StoredReplyEntry = {
      id,
      realPath: check.realPath,
      name: check.safeName,
      mime: check.spec.mime,
      kind: check.spec.kind,
      ext: check.spec.ext,
      size: check.size,
      createdAt: ts,
      lastAccessedAt: ts,
    };
    this.byId.set(id, entry);
    this.byPath.set(check.realPath, id);
    return { ...entry, referenced: true };
  }

  /** TOCTOU-safe serve-time resolution: rejects symlink swaps, path drift, or content spoofing. */
  resolve(id: string): ResolvedChatAttachment | null {
    if (!CHAT_ATTACH_ID_RE.test(id)) return null;
    const entry = this.byId.get(id);
    if (!entry) return null;

    try {
      const lst = lstatSync(entry.realPath);
      if (lst.isSymbolicLink() || !lst.isFile()) {
        this.evict(id);
        return null;
      }
    } catch {
      this.evict(id);
      return null;
    }

    const check = checkBotReplyAttachmentPath(entry.realPath, this.policy, this.pathOpts);
    if (!check.ok || check.realPath !== entry.realPath || check.spec.mime !== entry.mime || check.spec.kind !== entry.kind) {
      this.evict(id);
      return null;
    }

    entry.size = check.size;
    this.touch(id, entry);
    return { ...entry, referenced: true };
  }
}

// ---------------------------------------------------------------------------
// Linear-time Markdown & Orca inline local-media extractor + clean text builder
// ---------------------------------------------------------------------------

/** Parses a Markdown link/image destination into a decoded absolute local filesystem path, or null for external/non-local URLs. */
export function parseLocalFileTarget(rawDest: string): string | null {
  let s = rawDest.trim();
  if (!s) return null;

  // Handle angle-bracketed Markdown destinations: `<file:///path/with spaces.png> "title"`
  if (s.startsWith("<")) {
    const close = s.indexOf(">");
    if (close < 0) return null;
    s = s.slice(1, close).trim();
  } else {
    // Strip optional Markdown title (`"title"` or `'title'`) separated by whitespace.
    const titleMatch = /^(.*?)\s+(?:"[^"]*"|'[^']*')\s*$/.exec(s);
    if (titleMatch) s = titleMatch[1]!.trim();
  }
  if (!s) return null;

  // Reject any external or non-file scheme immediately (keep untouched in text).
  if (/^(?:https?|mailto|tel|data|javascript|blob|ftp):/i.test(s)) return null;
  if (s.startsWith("//")) return null;

  if (/^file:/i.test(s)) {
    let parsed: URL;
    try {
      parsed = new URL(s);
    } catch {
      return null;
    }
    if (parsed.protocol !== "file:") return null;
    // Block remote file:// hosts (only empty host or localhost).
    if (parsed.hostname && parsed.hostname.toLowerCase() !== "localhost") return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(parsed.pathname);
    } catch {
      return null;
    }
    return isAbsolute(decoded) ? decoded : null;
  }

  // Raw absolute POSIX path (optional `#L10-L20` line fragment stripped).
  if (s.startsWith("/")) {
    const hashIdx = s.indexOf("#");
    const withoutFrag = hashIdx >= 0 ? s.slice(0, hashIdx) : s;
    let decoded: string;
    try {
      decoded = withoutFrag.includes("%") ? decodeURIComponent(withoutFrag) : withoutFrag;
    } catch {
      return null;
    }
    return isAbsolute(decoded) ? decoded : null;
  }

  return null;
}

interface CandidateMatch {
  start: number;
  end: number;
  localPath: string;
  isInlineAt: boolean;
}

const INLINE_AT_BEFORE_RE = /^[\s(:[\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]$/;

function computeFencedRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let fenceStart = 0;
  let pos = 0;
  while (pos <= text.length) {
    const nl = text.indexOf("\n", pos);
    const end = nl < 0 ? text.length : nl;
    const line = text.slice(pos, end);
    const trimmed = line.replace(/^\s{0,3}/, "");
    const m = /^(`{3,}|~{3,})/.exec(trimmed);
    if (!inFence) {
      if (m) {
        inFence = true;
        fenceChar = m[1]![0]!;
        fenceLen = m[1]!.length;
        fenceStart = pos;
      }
    } else if (m && m[1]![0] === fenceChar && m[1]!.length >= fenceLen && trimmed.slice(m[1]!.length).trim() === "") {
      ranges.push([fenceStart, nl < 0 ? text.length : nl + 1]);
      inFence = false;
    }
    if (nl < 0) break;
    pos = nl + 1;
  }
  if (inFence) ranges.push([fenceStart, text.length]);
  return ranges;
}

function insideRanges(pos: number, ranges: readonly [number, number][]): boolean {
  for (const [s, e] of ranges) {
    if (pos >= s && pos < e) return true;
    if (s > pos) break;
  }
  return false;
}

/** Linear-time scanner for `![alt](dest)`, `[label](dest)`, and Orca `@"/abs/path"`. */
function scanLocalMediaCandidates(text: string): CandidateMatch[] {
  const fenced = computeFencedRanges(text);
  const matches: CandidateMatch[] = [];
  const n = text.length;
  let i = 0;

  while (i < n) {
    if (insideRanges(i, fenced)) {
      i++;
      continue;
    }

    // 1. Markdown image `![alt](dest)` or link `[label](dest)`
    if ((text[i] === "!" && text[i + 1] === "[") || text[i] === "[") {
      const start = i;
      const bracketStart = text[i] === "!" ? i + 1 : i;
      // Find matching `]` on the same line (no nested unescaped newlines).
      let j = bracketStart + 1;
      let closeBracket = -1;
      while (j < n && text[j] !== "\n" && text[j] !== "\r") {
        if (text[j] === "\\" && j + 1 < n) {
          j += 2;
          continue;
        }
        if (text[j] === "]") {
          closeBracket = j;
          break;
        }
        j++;
      }
      if (closeBracket > bracketStart && text[closeBracket + 1] === "(") {
        let k = closeBracket + 2;
        let closeParen = -1;
        let depth = 0;
        let inAngle = false;
        while (k < n && text[k] !== "\n" && text[k] !== "\r") {
          const ch = text[k]!;
          if (ch === "\\" && k + 1 < n) {
            k += 2;
            continue;
          }
          if (ch === "<" && k === closeBracket + 2) {
            inAngle = true;
          } else if (ch === ">" && inAngle) {
            inAngle = false;
          } else if (!inAngle) {
            if (ch === "(") depth++;
            else if (ch === ")") {
              if (depth === 0) {
                closeParen = k;
                break;
              }
              depth--;
            }
          }
          k++;
        }
        if (closeParen > closeBracket + 2) {
          const rawDest = text.slice(closeBracket + 2, closeParen);
          const localPath = parseLocalFileTarget(rawDest);
          if (localPath) {
            matches.push({ start, end: closeParen + 1, localPath, isInlineAt: false });
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // 2. Orca inline attachment notation `@"/abs/path"`
    if (text[i] === "@" && text[i + 1] === '"') {
      const prevOk = i === 0 || INLINE_AT_BEFORE_RE.test(text[i - 1]!);
      if (prevOk) {
        let k = i + 2;
        let closeQuote = -1;
        while (k < n && text[k] !== "\n" && text[k] !== "\r") {
          if (text[k] === '"') {
            closeQuote = k;
            break;
          }
          k++;
        }
        if (closeQuote > i + 2) {
          const rawTarget = text.slice(i + 2, closeQuote);
          const localPath = parseLocalFileTarget(rawTarget);
          if (localPath) {
            matches.push({ start: i, end: closeQuote + 1, localPath, isInlineAt: true });
          }
          i = closeQuote + 1;
          continue;
        }
      }
    }

    i++;
  }

  return matches;
}

const EMPTY_LIST_ITEM_RE = /^[ \t]*(?:[-*+•]|(?:\d+[.)]))[ \t]*(?:[:：\-–—][ \t]*)?$/;

function removeSpansAndCleanText(raw: string, removals: readonly { start: number; end: number }[]): string {
  if (!removals.length) return raw;

  // Track which line numbers were touched so untouched lines (like code blocks) stay exact.
  const lineStarts: number[] = [0];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\n") lineStarts.push(i + 1);
  }

  const lineIndexOf = (pos: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lineStarts[mid]! <= pos) lo = mid + 1;
      else hi = mid - 1;
    }
    return Math.max(0, hi);
  };

  const touchedLines = new Set<number>();
  for (const r of removals) {
    touchedLines.add(lineIndexOf(r.start));
  }

  // Rebuild string removing matched spans.
  let out = "";
  let cursor = 0;
  for (const r of removals) {
    out += raw.slice(cursor, r.start);
    cursor = r.end;
  }
  out += raw.slice(cursor);

  // Clean only touched lines (collapse duplicate spaces, drop empty list markers).
  const lines = out.split("\n");
  const cleanedLines: string[] = [];
  for (let idx = 0; idx < lines.length; idx++) {
    let line = lines[idx]!;
    if (touchedLines.has(idx)) {
      line = line.replace(/[ \t]{2,}/g, " ").trim();
      if (EMPTY_LIST_ITEM_RE.test(line)) line = "";
    }
    cleanedLines.push(line);
  }

  return cleanedLines
    .join("\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface ExtractedBotReply {
  text: string;
  attachments: ChatAttachment[];
  hadReplacements: boolean;
}

/**
 * Extracts valid, policy-approved local attachments from a Bot reply, registers opaque IDs,
 * and returns cleaned display text with converted local-path mentions removed.
 * External http(s) links and rejected paths remain untouched (rejected paths are never attached or served).
 */
export function extractBotReplyAttachments(
  rawText: string,
  registry: BotReplyAttachmentRegistry | null,
  maxAttachments = BOT_REPLY_MAX_PER_MESSAGE,
): ExtractedBotReply {
  if (!registry || !rawText) {
    return { text: rawText.slice(0, CHAT_TEXT_MAX), attachments: [], hadReplacements: false };
  }

  const candidates = scanLocalMediaCandidates(rawText);
  if (!candidates.length) {
    return { text: rawText.slice(0, CHAT_TEXT_MAX), attachments: [], hadReplacements: false };
  }

  const attachments: ChatAttachment[] = [];
  const seenIds = new Set<string>();
  const acceptedSpans: Array<{ start: number; end: number }> = [];
  const cap = Math.max(0, Math.min(BOT_REPLY_MAX_PER_MESSAGE, maxAttachments));

  for (const cand of candidates) {
    if (attachments.length >= cap) {
      const existing = registry.findExisting(cand.localPath);
      if (existing && seenIds.has(existing.id)) {
        acceptedSpans.push({ start: cand.start, end: cand.end });
      }
      continue;
    }
    const resolved = registry.register(cand.localPath);
    if (!resolved) continue;
    if (seenIds.has(resolved.id)) {
      acceptedSpans.push({ start: cand.start, end: cand.end });
      continue;
    }
    seenIds.add(resolved.id);
    attachments.push(attachmentView(resolved));
    acceptedSpans.push({ start: cand.start, end: cand.end });
  }

  if (!acceptedSpans.length) {
    return { text: rawText.slice(0, CHAT_TEXT_MAX), attachments: [], hadReplacements: false };
  }

  const cleaned = removeSpansAndCleanText(rawText, acceptedSpans).slice(0, CHAT_TEXT_MAX);
  return { text: cleaned, attachments, hadReplacements: true };
}

/** The words a reader keeps from one local image, link or `@"/abs/path"`: never its directories. */
function localMediaWords(span: string, match: CandidateMatch): string {
  const name = match.localPath.split(/[\\/]/).filter(Boolean).pop() ?? "";
  if (match.isInlineAt) return name;
  const label = /^!?\[((?:\\.|[^\]\n])*)\]/.exec(span)?.[1]?.trim() ?? "";
  return label || name;
}

/**
 * Takes the local paths out of a whole bot reply but keeps its words, as its reply bubble shows
 * them: a local link or image keeps its label (or the file's name when it has none) and an
 * `@"/abs/path"` mention keeps the file's name. No directory ever stays.
 */
export function localMediaToWords(text: string): string {
  if (!text) return "";
  const candidates = scanLocalMediaCandidates(text);
  if (!candidates.length) return text;
  let out = "";
  let cursor = 0;
  for (const c of candidates) {
    out += text.slice(cursor, c.start) + localMediaWords(text.slice(c.start, c.end), c);
    cursor = c.end;
  }
  return out + text.slice(cursor);
}

/**
 * A text cut short (Orca's preview, or a long reply cut for the view) may end inside a link or an
 * `@"…"` mention, which then no longer reads as one and would show its half target, maybe a local
 * path: a link keeps its label and the mention goes. Scans back from the end only (no regex that
 * could backtrack over a huge reply).
 */
export function dropCutLinkTail(text: string): string {
  let out = text;
  const open = out.lastIndexOf("](");
  if (open >= 0 && !targetCloses(out, open + 2)) {
    const start = out.lastIndexOf("[", open);
    if (start >= 0 && !out.slice(start, open).includes("\n")) {
      const from = start > 0 && out[start - 1] === "!" ? start - 1 : start;
      out = out.slice(0, from) + out.slice(start + 1, open).trim();
    }
  }
  const at = out.lastIndexOf("@\"");
  if (at >= 0 && !/["\n]/.test(out.slice(at + 2))) out = out.slice(0, at);
  return out === text ? text : out.trimEnd();
}

/**
 * Whether a link target starting at `from` ends on its line: its `(` closed by the matching `)`, as a
 * path may hold brackets of its own (`/Users/x (1)/a.md`). A line break ends it too (no link then).
 */
function targetCloses(text: string, from: number): boolean {
  let depth = 1;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n") return true;
    if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return true;
  }
  return false;
}

/**
 * Strips any local Markdown image/link (`file://...` or `/abs/path`) or `@"/abs/path"` mentions
 * from an Orca `lastSaid` preview string so raw local filesystem paths never leak into the UI preview.
 */
export function stripLocalMediaPreviewNoise(preview: string): string {
  if (!preview) return "";
  const candidates = scanLocalMediaCandidates(preview);
  if (!candidates.length) return preview;
  return removeSpansAndCleanText(preview, candidates);
}
