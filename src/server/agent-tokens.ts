// Per-agent access token store (Item #421 U7).
//
// Security invariants:
// - Stores only SHA-256 hex digests on disk (never plaintext tokens).
// - Path passes checkStatePath; parent directory 0700, file 0600, O_EXCL temp file + atomic rename.
// - Never calls existsSync before lstatSync: inspects lstatSync directly to refuse symlinks (including
//   dangling symlinks) and non-regular files without ever following, moving, or overwriting them.
// - Tightens overly permissive file modes (e.g. 0644 -> 0600) automatically on load.
// - Fail-closed on corruption / schema mismatch / size cap violation / read error: marks `corrupt = true`
//   and `readOnly = true`, and forces `allowLegacyShared = false` unless the emergency override
//   `SWIPEDUCK_ALLOW_LEGACY_TOKEN=1` is set. The file stays where it is, so every restart finds it and
//   stays closed; only the owner's `swipeduck token recovery --enable-legacy` replaces it. A missing store
//   next to an `.unreadable-<ts>` copy is a lost store, not a first use, and is closed as well.
// - Never writes over a store something else changed since this process last read or wrote it.
// - Constant-time full-scan verification via crypto.timingSafeEqual (no early break).
// - Throttled `lastUsedAt` persistence (default 60s) with atomic flush on `dispose()`.

import { envValue } from "./brand-env";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  AGENT_TOKEN_DEFAULT_GRACE_HOURS,
  AGENT_TOKEN_HASH_RE,
  AGENT_TOKEN_ID_RE,
  AGENT_TOKEN_MAX_EXPIRY_DAYS,
  AGENT_TOKEN_PREFIX,
  AGENT_TOKEN_PREFIX_RE,
  AGENT_TOKENS_MAX,
  AGENT_TOKENS_MAX_BYTES,
  AGENT_TOKENS_VERSION,
  DEFAULT_AGENT_TOKEN_SCOPES,
  defaultAgentTokenPolicy,
  isValidAgentTokenGraceHours,
  isValidAgentTokenId,
  parseAgentTokenAgent,
  parseAgentTokenScopes,
  sanitizeAgentTokenLabel,
  toPublicAgentToken,
  type AgentTokenGraceHours,
  type AgentTokenPolicy,
  type AgentTokenScope,
  type AgentTokensStoreFile,
  type PublicAgentToken,
  type StoredAgentToken,
} from "../shared/agent-tokens";
import { checkStatePath, resolveDataDir } from "./security";

/** HTTP-mappable error thrown by AgentTokenStore (kept cycle-free from card-core/inbox). */
export class AgentTokenError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "AgentTokenError";
  }
}

export const AGENT_TOKENS_LAST_USED_FLUSH_MS = 60_000;
const DUMMY_HASH = Buffer.alloc(32);

export interface AgentTokenStoreOptions {
  /** Store path (`null` = memory-only, `undefined` = SWIPEDUCK_AGENT_TOKENS_PATH or `<dataDir>/agent-tokens.json`). */
  path?: string | null;
  /** Environment variables (for emergency legacy overrides and default path). */
  env?: NodeJS.ProcessEnv;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
  /** Throttle interval for `lastUsedAt` disk writes in ms (default 60,000 ms). */
  lastUsedFlushMs?: number;
  /** Safe logger (never logs plaintext tokens or hashes). */
  log?: (msg: string) => void;
}

export interface AgentTokenVerifyMatch {
  tokenId: string;
  agent: string;
  agentKey: string;
  scopes: ReadonlySet<AgentTokenScope>;
  viaGracePeriod: boolean;
}

export interface CreateAgentTokenInput {
  agent: unknown;
  label?: unknown;
  scopes?: unknown;
  /** Expiry in days from now (`null` or `undefined` = no expiry). */
  expiresInDays?: unknown;
}

export interface RotateAgentTokenInput {
  graceHours?: unknown;
  /** New expiry in days from now, `null` for none. Omitted: the current expiry stays (refused once it has passed). */
  expiresInDays?: unknown;
  /** The `tokenPrefix` the caller is looking at: a token replaced since then is not replaced again. */
  expectedPrefix?: unknown;
}

export interface UpdateAgentTokenPolicyInput {
  allowLegacyShared?: unknown;
  strictAgentBinding?: unknown;
}

export interface AgentTokensRecoveryResult {
  path: string;
  action: "created" | "updated" | "recovered_corrupt";
  backupPath?: string;
  tokenCount: number;
}

export interface AgentTokensInspectResult {
  path: string;
  exists: boolean;
  symlink: boolean;
  regular: boolean;
  mode?: string;
  modeOk?: boolean;
  corrupt: boolean;
  allowLegacyShared?: boolean;
  strictAgentBinding?: boolean;
  totalCount?: number;
  activeCount?: number;
  graceCount?: number;
  revokedCount?: number;
  expiredCount?: number;
  problem?: string;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function envFlagTrue(v: string | undefined): boolean {
  const s = v?.trim().toLowerCase();
  return s === "1" || s === "true";
}

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function sha256Buf(raw: string): Buffer {
  return createHash("sha256").update(raw, "utf8").digest();
}

function mintAgentTokenPlaintext(): string {
  return `${AGENT_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

function mintAgentTokenId(): string {
  return `tok_${randomBytes(8).toString("hex")}`;
}

const DAY_MS = 86_400_000;

function parseExpiryDays(raw: unknown): number | null {
  if (raw === null) return null;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > AGENT_TOKEN_MAX_EXPIRY_DAYS) {
    throw new AgentTokenError(
      "bad_expiry",
      `expiresInDays must be null or an integer between 1 and ${AGENT_TOKEN_MAX_EXPIRY_DAYS}`,
      400,
    );
  }
  return raw;
}

function errnoCode(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException | null)?.code;
}

/**
 * Verifies no ancestor directory of `targetPath` is a symlink, except macOS system `/tmp` and `/var`
 * pointing to `/private/tmp` and `/private/var`.
 */
function assertNoUnexpectedParentSymlink(targetPath: string): void {
  for (let dir = dirname(targetPath); dirname(dir) !== dir; dir = dirname(dir)) {
    let st;
    try {
      st = lstatSync(dir);
    } catch (e) {
      if (errnoCode(e) === "ENOENT") continue;
      throw e;
    }
    if (!st.isSymbolicLink()) continue;
    if (process.platform === "darwin" && (dir === "/tmp" || dir === "/var")) {
      try {
        if (realpathSync(dir) === `/private${dir}`) continue;
      } catch {
        /* fall through to reject */
      }
    }
    throw new Error("agent tokens parent directory is a symlink");
  }
}

/**
 * Direct `lstatSync` check (never calls `existsSync`). Returns `null` on `ENOENT`, throws on
 * symlinks (including dangling symlinks) or non-regular files.
 */
function statRegularOrMissing(path: string): Stats | null {
  try {
    const st = lstatSync(path);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error("agent tokens store must be a regular file (not a symlink)");
    }
    return st;
  } catch (e) {
    if (errnoCode(e) === "ENOENT") return null;
    throw e;
  }
}

/** Makes the store's directory private (0700). True when it had been open to others. Refuses a symlink. */
function tightenStoreDir(dir: string): boolean {
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error("agent tokens parent directory is invalid");
  }
  if ((st.mode & 0o077) === 0) return false;
  chmodSync(dir, 0o700);
  return true;
}

function writeStoreAtomicStrict(path: string, data: string): void {
  if (Buffer.byteLength(data, "utf8") > AGENT_TOKENS_MAX_BYTES) {
    throw new AgentTokenError("store_too_large", "agent tokens store exceeds maximum size", 500);
  }
  assertNoUnexpectedParentSymlink(path);
  const dir = dirname(path);
  try {
    lstatSync(dir);
  } catch (e) {
    if (errnoCode(e) !== "ENOENT") throw e;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  tightenStoreDir(dir);

  // Re-check target right before replacing so we never overwrite a symlink or non-regular file.
  statRegularOrMissing(path);

  const tmp = join(dir, `.agent-tokens.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

const unreadablePrefix = (path: string): string => `${basename(path)}.unreadable-`;

/**
 * True when a copy of an unreadable store lies next to `path`. Without the store itself that means a
 * store existed and was lost half-way through being set aside, so it must not count as a first use.
 */
function hasUnreadableCopy(path: string): boolean {
  try {
    const prefix = unreadablePrefix(path);
    return readdirSync(dirname(path)).some((name) => name.startsWith(prefix));
  } catch (e) {
    return errnoCode(e) !== "ENOENT";
  }
}

function readStoreText(path: string, size: number): string {
  if (size > AGENT_TOKENS_MAX_BYTES) throw new Error(`store exceeds ${AGENT_TOKENS_MAX_BYTES} bytes`);
  return readFileSync(path, "utf8");
}

function parseStoredToken(raw: unknown): StoredAgentToken | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== "string" || !AGENT_TOKEN_ID_RE.test(raw.id)) return null;
  const parsedAgent = parseAgentTokenAgent(raw.agent);
  if (!parsedAgent) return null;
  if (typeof raw.agentKey !== "string" || raw.agentKey !== parsedAgent.agentKey) return null;
  if (typeof raw.label !== "string" || raw.label.length > 128) return null;
  const label = sanitizeAgentTokenLabel(raw.label);
  if (typeof raw.tokenPrefix !== "string" || !AGENT_TOKEN_PREFIX_RE.test(raw.tokenPrefix)) return null;
  if (typeof raw.tokenHash !== "string" || !AGENT_TOKEN_HASH_RE.test(raw.tokenHash)) return null;
  const scopes = parseAgentTokenScopes(raw.scopes);
  if (!scopes) return null;
  if (typeof raw.createdAt !== "number" || !Number.isFinite(raw.createdAt) || raw.createdAt <= 0) return null;
  const expiresAt = raw.expiresAt === null ? null : typeof raw.expiresAt === "number" && Number.isFinite(raw.expiresAt) && raw.expiresAt > 0 ? Math.floor(raw.expiresAt) : undefined;
  if (expiresAt === undefined) return null;
  // Records written before `expiresInDays` existed had one expiry, counted from their creation.
  const expiresInDays =
    raw.expiresInDays === undefined
      ? expiresAt === null
        ? null
        : Math.min(AGENT_TOKEN_MAX_EXPIRY_DAYS, Math.max(1, Math.round((expiresAt - raw.createdAt) / DAY_MS)))
      : (raw.expiresInDays as number | null);
  if (expiresInDays === null ? expiresAt !== null : expiresAt === null || !Number.isInteger(expiresInDays) || expiresInDays < 1) return null;

  const previousHash = raw.previousHash === null ? null : typeof raw.previousHash === "string" && AGENT_TOKEN_HASH_RE.test(raw.previousHash) ? raw.previousHash : undefined;
  if (previousHash === undefined) return null;
  const previousPrefix = raw.previousPrefix === null ? null : typeof raw.previousPrefix === "string" && AGENT_TOKEN_PREFIX_RE.test(raw.previousPrefix) ? raw.previousPrefix : undefined;
  if (previousPrefix === undefined) return null;
  const graceUntil = raw.graceUntil === null ? null : typeof raw.graceUntil === "number" && Number.isFinite(raw.graceUntil) && raw.graceUntil > 0 ? Math.floor(raw.graceUntil) : undefined;
  if (graceUntil === undefined) return null;
  if ((previousHash === null) !== (previousPrefix === null) || (previousHash === null) !== (graceUntil === null)) return null;

  const revokedAt = raw.revokedAt === null ? null : typeof raw.revokedAt === "number" && Number.isFinite(raw.revokedAt) && raw.revokedAt > 0 ? Math.floor(raw.revokedAt) : undefined;
  if (revokedAt === undefined) return null;
  const lastUsedAt = raw.lastUsedAt === null ? null : typeof raw.lastUsedAt === "number" && Number.isFinite(raw.lastUsedAt) && raw.lastUsedAt > 0 ? Math.floor(raw.lastUsedAt) : undefined;
  if (lastUsedAt === undefined) return null;

  return {
    id: raw.id,
    agent: parsedAgent.agent,
    agentKey: parsedAgent.agentKey,
    label,
    tokenPrefix: raw.tokenPrefix,
    tokenHash: raw.tokenHash,
    scopes,
    createdAt: Math.floor(raw.createdAt),
    expiresAt,
    expiresInDays,
    previousHash: revokedAt !== null ? null : previousHash,
    previousPrefix: revokedAt !== null ? null : previousPrefix,
    graceUntil: revokedAt !== null ? null : graceUntil,
    revokedAt,
    lastUsedAt,
  };
}

function parseStoreFile(raw: unknown): AgentTokensStoreFile {
  if (!isPlainObject(raw)) throw new Error("root must be a JSON object");
  if (raw.v !== AGENT_TOKENS_VERSION) throw new Error("unsupported schema version");
  if (typeof raw.allowLegacyShared !== "boolean") throw new Error("allowLegacyShared must be boolean");
  if (typeof raw.strictAgentBinding !== "boolean") throw new Error("strictAgentBinding must be boolean");
  if (typeof raw.updatedAt !== "number" || !Number.isFinite(raw.updatedAt) || raw.updatedAt < 0) {
    throw new Error("updatedAt must be a finite number");
  }
  if (!Array.isArray(raw.tokens)) throw new Error("tokens must be an array");
  if (raw.tokens.length > AGENT_TOKENS_MAX) throw new Error(`tokens exceeds cap (${AGENT_TOKENS_MAX})`);

  const seenIds = new Set<string>();
  const tokens: StoredAgentToken[] = [];
  for (const item of raw.tokens) {
    const parsed = parseStoredToken(item);
    if (!parsed) throw new Error("invalid token record in store");
    if (seenIds.has(parsed.id)) throw new Error("duplicate token id in store");
    seenIds.add(parsed.id);
    tokens.push(parsed);
  }
  return {
    v: AGENT_TOKENS_VERSION,
    allowLegacyShared: raw.allowLegacyShared,
    strictAgentBinding: raw.strictAgentBinding,
    updatedAt: Math.floor(raw.updatedAt),
    tokens,
  };
}

export function resolveAgentTokensPath(
  opt: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (opt === null) return null;
  const p = opt ?? (envValue("AGENT_TOKENS_PATH", env)?.trim() || join(resolveDataDir(env), "agent-tokens.json"));
  return checkStatePath(p, "agent tokens store");
}

export class AgentTokenStore {
  readonly path: string | null;
  readonly legacyForcedByEnv: boolean;
  readonly legacyDisabledByEnv: boolean;
  readonly lastUsedFlushMs: number;
  /** True when the on-disk file was corrupt, a symlink, or unreadable; refuses mutations. */
  readOnly = false;
  /** True when the on-disk file failed integrity/schema validation and fell back fail-closed. */
  corrupt = false;

  private tokens: StoredAgentToken[] = [];
  private policy: AgentTokenPolicy = defaultAgentTokenPolicy();
  private updatedAt: number;
  private dirtyLastUsed = false;
  private lastFlushAt = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  /** Digest of the store as this process last read or wrote it (`null`: there was none). */
  private knownContent: string | null = null;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  constructor(opts: AgentTokenStoreOptions = {}) {
    const env = opts.env ?? process.env;
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? Date.now;
    this.updatedAt = Math.floor(this.now());
    this.legacyForcedByEnv = envFlagTrue(envValue("ALLOW_LEGACY_TOKEN", env));
    this.legacyDisabledByEnv = envFlagTrue(envValue("DISABLE_LEGACY_TOKEN", env));
    if (this.legacyForcedByEnv && this.legacyDisabledByEnv) throw new Error("Conflicting ALLOW_LEGACY_TOKEN and DISABLE_LEGACY_TOKEN settings");
    this.lastUsedFlushMs =
      typeof opts.lastUsedFlushMs === "number" && Number.isFinite(opts.lastUsedFlushMs) && opts.lastUsedFlushMs >= 0
        ? Math.floor(opts.lastUsedFlushMs)
        : AGENT_TOKENS_LAST_USED_FLUSH_MS;

    if (this.legacyForcedByEnv) {
      this.log("[SECURITY WARNING] SWIPEDUCK_ALLOW_LEGACY_TOKEN=1 is active; legacy shared inbox token is forced enabled for this process");
    }

    let resolved: string | null = null;
    try {
      resolved = resolveAgentTokensPath(opts.path, env);
    } catch (e) {
      this.log(`[agent-tokens] ${(e as Error).message.slice(0, 120)}; failing closed in read-only mode`);
      this.corrupt = true;
      this.readOnly = true;
      this.policy.allowLegacyShared = false;
      resolved = null;
    }
    this.path = resolved;
    if (this.path) this.load();
  }

  /** Closed until the owner runs the recovery command: no token passes, nothing on disk is touched. */
  private failClosed(reason: string): void {
    this.corrupt = true;
    this.readOnly = true;
    this.policy = { allowLegacyShared: false, strictAgentBinding: true };
    this.tokens = [];
    this.log(`[agent-tokens] ${reason}; failing closed until \`swipeduck token recovery --enable-legacy\` is run`);
  }

  private load(): void {
    if (!this.path) return;
    let st: Stats | null;
    try {
      assertNoUnexpectedParentSymlink(this.path);
      // Symlink (including dangling symlink) or non-regular file: NEVER follow, move, or overwrite.
      st = statRegularOrMissing(this.path);
    } catch (e) {
      this.failClosed((e as Error).message.slice(0, 120));
      return;
    }
    if (!st) {
      if (hasUnreadableCopy(this.path)) this.failClosed("store is missing but an unreadable copy of it exists");
      return;
    }

    try {
      if (tightenStoreDir(dirname(this.path))) this.log("[agent-tokens] tightened store directory permissions to 0700");
    } catch {
      this.log("[agent-tokens] could not tighten store directory permissions to 0700");
    }
    if ((st.mode & 0o077) !== 0) {
      try {
        chmodSync(this.path, 0o600);
        this.log("[agent-tokens] tightened store permissions to 0600");
      } catch {
        this.log("[agent-tokens] could not tighten store permissions to 0600");
      }
    }

    try {
      const text = readStoreText(this.path, st.size);
      const file = parseStoreFile(JSON.parse(text));
      this.policy = {
        allowLegacyShared: file.allowLegacyShared,
        strictAgentBinding: file.strictAgentBinding,
      };
      this.updatedAt = file.updatedAt;
      this.tokens = file.tokens;
      this.knownContent = sha256Hex(text);
    } catch (e) {
      this.failClosed(`store unreadable (${(e as Error).message.slice(0, 100)})`);
    }
  }

  /**
   * True when the store is no longer what this process last read or wrote, e.g. after the recovery
   * command. A store that is gone is not a change: writing it again keeps the stricter state.
   */
  private changedOutside(): boolean {
    const st = this.path ? statRegularOrMissing(this.path) : null;
    if (!st) return false;
    try {
      return sha256Hex(readStoreText(this.path!, st.size)) !== this.knownContent;
    } catch {
      return true;
    }
  }

  private writeStore(): void {
    const text = this.serialize();
    writeStoreAtomicStrict(this.path!, text);
    this.knownContent = sha256Hex(text);
  }

  private assertWritable(): void {
    if (this.readOnly) {
      throw new AgentTokenError(
        "store_readonly",
        this.corrupt
          ? "agent tokens store is corrupt and read-only; run `swipeduck token recovery --enable-legacy` to recover"
          : "agent tokens store is read-only",
        503,
      );
    }
  }

  private pruneExpiredGrace(now: number): void {
    for (const rec of this.tokens) {
      if (rec.revokedAt !== null || (rec.graceUntil !== null && now >= rec.graceUntil)) {
        rec.previousHash = null;
        rec.previousPrefix = null;
        rec.graceUntil = null;
      }
    }
  }

  private serialize(): string {
    const file: AgentTokensStoreFile = {
      v: AGENT_TOKENS_VERSION,
      allowLegacyShared: this.policy.allowLegacyShared,
      strictAgentBinding: this.policy.strictAgentBinding,
      updatedAt: this.updatedAt,
      tokens: this.tokens,
    };
    return JSON.stringify(file, null, 2) + "\n";
  }

  private persistStrict(now: number): void {
    this.pruneExpiredGrace(now);
    this.updatedAt = Math.floor(now);
    if (!this.path) {
      this.dirtyLastUsed = false;
      return;
    }
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    try {
      if (this.changedOutside()) {
        throw new AgentTokenError("store_changed", "agent tokens store was changed outside this server; restart SwipeDuck to load it", 409);
      }
      this.writeStore();
      this.dirtyLastUsed = false;
      this.lastFlushAt = Math.floor(now);
    } catch (e) {
      if (e instanceof AgentTokenError) throw e;
      const msg = (e as Error).message;
      if (msg.includes("symlink") || msg.includes("regular file")) {
        this.readOnly = true;
        throw new AgentTokenError("store_readonly", "agent tokens store refused non-regular target", 503);
      }
      throw new AgentTokenError("store_write_failed", "failed to write agent tokens store", 503);
    }
  }

  private scheduleLastUsedFlush(): void {
    if (this.flushTimer !== null || !this.path || this.readOnly || this.disposed) return;
    const elapsed = this.lastFlushAt > 0 ? Math.max(0, this.now() - this.lastFlushAt) : 0;
    const delay = this.lastUsedFlushMs === 0 ? 0 : Math.max(1, this.lastUsedFlushMs - elapsed);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushLastUsed();
    }, delay);
    (this.flushTimer as { unref?: () => void }).unref?.();
  }

  /** Flushes pending `lastUsedAt` updates to disk (throttled path, never throws). */
  flushLastUsed(at: number = this.now()): boolean {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.dirtyLastUsed || !this.path || this.readOnly) return false;
    try {
      if (this.changedOutside()) {
        this.log("[agent-tokens] store was changed outside this server; leaving it for the next start");
        this.lastFlushAt = Math.floor(at);
        return false;
      }
      this.pruneExpiredGrace(at);
      this.writeStore();
      this.dirtyLastUsed = false;
      this.lastFlushAt = Math.floor(at);
      return true;
    } catch {
      this.lastFlushAt = Math.floor(at);
      this.log("[agent-tokens] throttled lastUsedAt write failed; keeping in memory");
      if (!this.disposed) this.scheduleLastUsedFlush();
      return false;
    }
  }

  /** Cancels pending throttle timer and flushes any dirty `lastUsedAt` state atomically on shutdown. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.flushLastUsed();
  }

  /** Effective legacy shared token acceptance policy (respects fail-closed + emergency/disable env flags). */
  isLegacySharedAllowed(): boolean {
    if (this.legacyForcedByEnv) return true;
    if (this.corrupt) return false;
    if (this.legacyDisabledByEnv) return false;
    return this.policy.allowLegacyShared;
  }

  isStrictAgentBinding(): boolean {
    return this.policy.strictAgentBinding;
  }

  getPolicy(): AgentTokenPolicy {
    return {
      allowLegacyShared: this.isLegacySharedAllowed(),
      strictAgentBinding: this.policy.strictAgentBinding,
    };
  }

  /** Returns public views of all tokens (newest first). Never includes hashes or plaintext. */
  list(now: number = this.now()): PublicAgentToken[] {
    return this.tokens
      .slice()
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
      .map((rec) => toPublicAgentToken(rec, now));
  }

  /** Count of currently usable (non-revoked, non-expired) per-agent tokens. */
  activeCount(now: number = this.now()): number {
    return this.tokens.filter((r) => r.revokedAt === null && (r.expiresAt === null || now < r.expiresAt)).length;
  }

  /**
   * Constant-time full-scan verification across all stored token hashes and active grace hashes.
   * Never short-circuits on a match. Updates `lastUsedAt` (60s throttled persist).
   */
  verify(rawToken: string, now: number = this.now()): AgentTokenVerifyMatch | null {
    if (!rawToken || !rawToken.startsWith(AGENT_TOKEN_PREFIX)) return null;
    const candidate = sha256Buf(rawToken);
    let matched: StoredAgentToken | null = null;
    let viaGracePeriod = false;

    for (const rec of this.tokens) {
      const primaryBuf = Buffer.from(rec.tokenHash, "hex");
      const primaryEq = primaryBuf.length === candidate.length && timingSafeEqual(candidate, primaryBuf);

      const prevBuf = rec.previousHash ? Buffer.from(rec.previousHash, "hex") : DUMMY_HASH;
      const prevEq = rec.previousHash !== null && prevBuf.length === candidate.length && timingSafeEqual(candidate, prevBuf);

      const usable = rec.revokedAt === null && (rec.expiresAt === null || now < rec.expiresAt);
      if (usable && primaryEq && matched === null) {
        matched = rec;
        viaGracePeriod = false;
      } else if (usable && prevEq && rec.graceUntil !== null && now < rec.graceUntil && matched === null) {
        matched = rec;
        viaGracePeriod = true;
      }
    }

    if (!matched) return null;

    const ts = Math.floor(now);
    matched.lastUsedAt = ts;
    this.dirtyLastUsed = true;
    if (this.path && !this.readOnly && !this.disposed) {
      if (this.lastUsedFlushMs === 0 || (this.lastFlushAt > 0 && ts - this.lastFlushAt >= this.lastUsedFlushMs)) {
        this.flushLastUsed(ts);
      } else {
        this.scheduleLastUsedFlush();
      }
    }

    if (viaGracePeriod) {
      this.log(`[auth] token ${matched.id} used via rotation grace period`);
    }

    return {
      tokenId: matched.id,
      agent: matched.agent,
      agentKey: matched.agentKey,
      scopes: new Set(matched.scopes),
      viaGracePeriod,
    };
  }

  /** Issues a new per-agent token; returns the plaintext once alongside its public metadata. */
  create(input: CreateAgentTokenInput): { token: string; record: PublicAgentToken } {
    this.assertWritable();
    const parsedAgent = parseAgentTokenAgent(input.agent);
    if (!parsedAgent) {
      throw new AgentTokenError("bad_agent", "agent must be a valid agent name", 400);
    }
    const label = input.label === undefined || input.label === null ? "" : sanitizeAgentTokenLabel(input.label);
    if (input.label !== undefined && input.label !== null && typeof input.label !== "string") {
      throw new AgentTokenError("bad_label", "label must be a string", 400);
    }
    const scopes = input.scopes === undefined ? [...DEFAULT_AGENT_TOKEN_SCOPES] : parseAgentTokenScopes(input.scopes);
    if (!scopes) {
      throw new AgentTokenError("bad_scopes", "scopes must be a non-empty list of valid scopes", 400);
    }

    const now = Math.floor(this.now());
    const expiresInDays = parseExpiryDays(input.expiresInDays ?? null);
    const expiresAt = expiresInDays === null ? null : now + expiresInDays * DAY_MS;

    if (this.tokens.length >= AGENT_TOKENS_MAX) {
      throw new AgentTokenError("token_limit", `at most ${AGENT_TOKENS_MAX} agent tokens can be stored; delete revoked tokens first`, 429);
    }

    const plaintext = mintAgentTokenPlaintext();
    let id = mintAgentTokenId();
    while (this.tokens.some((t) => t.id === id)) id = mintAgentTokenId();

    const rec: StoredAgentToken = {
      id,
      agent: parsedAgent.agent,
      agentKey: parsedAgent.agentKey,
      label,
      tokenPrefix: plaintext.slice(0, 10),
      tokenHash: sha256Hex(plaintext),
      scopes,
      createdAt: now,
      expiresAt,
      expiresInDays,
      previousHash: null,
      previousPrefix: null,
      graceUntil: null,
      revokedAt: null,
      lastUsedAt: null,
    };

    const prevTokens = this.tokens.slice();
    const prevUpdatedAt = this.updatedAt;
    this.tokens.push(rec);
    try {
      this.persistStrict(now);
    } catch (e) {
      this.tokens = prevTokens;
      this.updatedAt = prevUpdatedAt;
      throw e;
    }
    this.log(`[agent-tokens] created ${rec.id} (${rec.tokenPrefix}...)`);
    return { token: plaintext, record: toPublicAgentToken(rec, now) };
  }

  /**
   * Zero-downtime rotation: issues a new token while keeping the previous hash valid for `graceHours`, but
   * never past the previous token's own expiry. An expired token gets no grace: it stays refused.
   */
  rotate(id: string, input: RotateAgentTokenInput = {}): { token: string; record: PublicAgentToken } {
    this.assertWritable();
    if (!isValidAgentTokenId(id)) {
      throw new AgentTokenError("bad_token_id", "invalid token id", 400);
    }
    const graceHours: AgentTokenGraceHours =
      input.graceHours === undefined ? AGENT_TOKEN_DEFAULT_GRACE_HOURS : (input.graceHours as AgentTokenGraceHours);
    if (!isValidAgentTokenGraceHours(graceHours)) {
      throw new AgentTokenError("bad_grace", "graceHours must be one of 0, 1, 6, 24, 72, 168", 400);
    }
    const expiresInDays = input.expiresInDays === undefined ? undefined : parseExpiryDays(input.expiresInDays);
    if (input.expectedPrefix !== undefined && typeof input.expectedPrefix !== "string") {
      throw new AgentTokenError("bad_prefix", "expectedPrefix must be a string", 400);
    }

    const idx = this.tokens.findIndex((t) => t.id === id);
    if (idx < 0) throw new AgentTokenError("not_found", "agent token not found", 404);
    const cur = this.tokens[idx]!;
    if (cur.revokedAt !== null) {
      throw new AgentTokenError("token_revoked", "cannot rotate a revoked token", 409);
    }
    if (input.expectedPrefix !== undefined && input.expectedPrefix !== cur.tokenPrefix) {
      throw new AgentTokenError("token_changed", "the token was already replaced; reload the list before rotating it again", 409);
    }

    const now = Math.floor(this.now());
    const oldExpiresAt = cur.expiresAt;
    const expired = oldExpiresAt !== null && now >= oldExpiresAt;
    if (expired && expiresInDays === undefined) {
      throw new AgentTokenError("token_expired", "the token has expired; choose a new expiry with expiresInDays (days, or null for none)", 409);
    }
    const plaintext = mintAgentTokenPlaintext();
    const snapshot = structuredClone(cur);
    const prevUpdatedAt = this.updatedAt;

    if (expiresInDays !== undefined) {
      cur.expiresInDays = expiresInDays;
      cur.expiresAt = expiresInDays === null ? null : now + expiresInDays * DAY_MS;
    }
    if (graceHours > 0 && !expired) {
      cur.previousHash = cur.tokenHash;
      cur.previousPrefix = cur.tokenPrefix;
      cur.graceUntil = Math.min(now + graceHours * 3_600_000, oldExpiresAt ?? Infinity, cur.expiresAt ?? Infinity);
    } else {
      cur.previousHash = null;
      cur.previousPrefix = null;
      cur.graceUntil = null;
    }
    cur.tokenPrefix = plaintext.slice(0, 10);
    cur.tokenHash = sha256Hex(plaintext);

    try {
      this.persistStrict(now);
    } catch (e) {
      this.tokens[idx] = snapshot;
      this.updatedAt = prevUpdatedAt;
      throw e;
    }
    this.log(`[agent-tokens] rotated ${cur.id} (graceHours=${graceHours})`);
    return { token: plaintext, record: toPublicAgentToken(cur, now) };
  }

  /** Immediately revokes both the current and any grace-period previous hash. */
  revoke(id: string): PublicAgentToken {
    this.assertWritable();
    if (!isValidAgentTokenId(id)) {
      throw new AgentTokenError("bad_token_id", "invalid token id", 400);
    }
    const idx = this.tokens.findIndex((t) => t.id === id);
    if (idx < 0) throw new AgentTokenError("not_found", "agent token not found", 404);
    const cur = this.tokens[idx]!;
    const now = Math.floor(this.now());
    if (cur.revokedAt !== null && cur.previousHash === null && cur.graceUntil === null) {
      return toPublicAgentToken(cur, now);
    }
    const snapshot = structuredClone(cur);
    const prevUpdatedAt = this.updatedAt;
    cur.revokedAt = cur.revokedAt ?? now;
    cur.previousHash = null;
    cur.previousPrefix = null;
    cur.graceUntil = null;
    try {
      this.persistStrict(now);
    } catch (e) {
      this.tokens[idx] = snapshot;
      this.updatedAt = prevUpdatedAt;
      throw e;
    }
    this.log(`[agent-tokens] revoked ${cur.id}`);
    return toPublicAgentToken(cur, now);
  }

  /** Permanently removes a revoked token record. Refuses active/expired tokens (`409 must_revoke_first`). */
  delete(id: string): void {
    this.assertWritable();
    if (!isValidAgentTokenId(id)) {
      throw new AgentTokenError("bad_token_id", "invalid token id", 400);
    }
    const idx = this.tokens.findIndex((t) => t.id === id);
    if (idx < 0) throw new AgentTokenError("not_found", "agent token not found", 404);
    const cur = this.tokens[idx]!;
    if (cur.revokedAt === null) {
      throw new AgentTokenError("must_revoke_first", "revoke the token before deleting it", 409);
    }
    const now = Math.floor(this.now());
    const prevTokens = this.tokens.slice();
    const prevUpdatedAt = this.updatedAt;
    this.tokens.splice(idx, 1);
    try {
      this.persistStrict(now);
    } catch (e) {
      this.tokens = prevTokens;
      this.updatedAt = prevUpdatedAt;
      throw e;
    }
    this.log(`[agent-tokens] deleted ${id}`);
  }

  /** Updates policy flags (`allowLegacyShared` / `strictAgentBinding`). */
  updatePolicy(input: UpdateAgentTokenPolicyInput): AgentTokenPolicy {
    this.assertWritable();
    if (input.allowLegacyShared !== undefined && typeof input.allowLegacyShared !== "boolean") {
      throw new AgentTokenError("bad_policy", "allowLegacyShared must be a boolean", 400);
    }
    if (input.strictAgentBinding !== undefined && typeof input.strictAgentBinding !== "boolean") {
      throw new AgentTokenError("bad_policy", "strictAgentBinding must be a boolean", 400);
    }
    if (input.allowLegacyShared === undefined && input.strictAgentBinding === undefined) {
      throw new AgentTokenError("bad_policy", "provide allowLegacyShared and/or strictAgentBinding", 400);
    }
    const prevPolicy = { ...this.policy };
    const prevUpdatedAt = this.updatedAt;
    const now = Math.floor(this.now());
    if (input.allowLegacyShared !== undefined) this.policy.allowLegacyShared = input.allowLegacyShared;
    if (input.strictAgentBinding !== undefined) this.policy.strictAgentBinding = input.strictAgentBinding;
    try {
      this.persistStrict(now);
    } catch (e) {
      this.policy = prevPolicy;
      this.updatedAt = prevUpdatedAt;
      throw e;
    }
    this.log(`[agent-tokens] policy updated allowLegacyShared=${this.policy.allowLegacyShared} strictAgentBinding=${this.policy.strictAgentBinding}`);
    return this.getPolicy();
  }
}

/**
 * Inspects `<dataDir>/agent-tokens.json` safely for `swipeduck doctor` (never reads or exposes plaintext/hashes).
 */
export function inspectAgentTokensStore(
  env: NodeJS.ProcessEnv = process.env,
  now: number = Date.now(),
): AgentTokensInspectResult {
  const path = resolveAgentTokensPath(undefined, env)!;
  try {
    assertNoUnexpectedParentSymlink(path);
  } catch (e) {
    return { path, exists: true, symlink: true, regular: false, corrupt: true, problem: (e as Error).message };
  }
  let st: Stats;
  try {
    st = lstatSync(path);
  } catch (e) {
    if (errnoCode(e) === "ENOENT") {
      if (!hasUnreadableCopy(path)) return { path, exists: false, symlink: false, regular: false, corrupt: false };
      const problem = "store is missing but an unreadable copy of it exists — run `swipeduck token recovery --enable-legacy`";
      return { path, exists: false, symlink: false, regular: false, corrupt: true, problem };
    }
    return { path, exists: true, symlink: false, regular: false, corrupt: true, problem: "could not stat agent tokens store" };
  }
  const symlink = st.isSymbolicLink();
  const regular = !symlink && st.isFile();
  const mode = (st.mode & 0o777).toString(8);
  const modeOk = (st.mode & 0o077) === 0;
  if (!regular) {
    return {
      path,
      exists: true,
      symlink,
      regular: false,
      mode,
      modeOk,
      corrupt: true,
      problem: "agent-tokens.json must be a regular file (not a symlink)",
    };
  }
  if (st.size > AGENT_TOKENS_MAX_BYTES) {
    return {
      path,
      exists: true,
      symlink: false,
      regular: true,
      mode,
      modeOk,
      corrupt: true,
      problem: `store exceeds ${AGENT_TOKENS_MAX_BYTES} bytes`,
    };
  }
  try {
    const file = parseStoreFile(JSON.parse(readFileSync(path, "utf8")));
    let activeCount = 0;
    let graceCount = 0;
    let revokedCount = 0;
    let expiredCount = 0;
    for (const t of file.tokens) {
      if (t.revokedAt !== null) revokedCount++;
      else if (t.expiresAt !== null && now >= t.expiresAt) expiredCount++;
      else if (t.graceUntil !== null && now < t.graceUntil) {
        activeCount++;
        graceCount++;
      } else {
        activeCount++;
      }
    }
    return {
      path,
      exists: true,
      symlink: false,
      regular: true,
      mode,
      modeOk,
      corrupt: false,
      allowLegacyShared: file.allowLegacyShared,
      strictAgentBinding: file.strictAgentBinding,
      totalCount: file.tokens.length,
      activeCount,
      graceCount,
      revokedCount,
      expiredCount,
      ...(!modeOk ? { problem: `permissions are ${mode}; expected 600 (the server tightens this on start)` } : {}),
    };
  } catch (e) {
    return {
      path,
      exists: true,
      symlink: false,
      regular: true,
      mode,
      modeOk,
      corrupt: true,
      problem: `corrupt store (${(e as Error).message.slice(0, 100)}) — run \`swipeduck token recovery --enable-legacy\``,
    };
  }
}

/**
 * CLI recovery helper (`swipeduck token recovery --enable-legacy`):
 * Re-enables `allowLegacyShared: true` in `<dataDir>/agent-tokens.json`, keeping every readable record.
 * An unreadable store is first copied to `.unreadable-<ts>` and then replaced in one step, so being cut
 * off half-way leaves it either still closed or recovered, never missing.
 * Refuses symlinks and non-regular files. Never outputs any tokens or hashes.
 */
export function recoverAgentTokensLegacy(
  env: NodeJS.ProcessEnv = process.env,
  now: number = Date.now(),
): AgentTokensRecoveryResult {
  const path = resolveAgentTokensPath(undefined, env)!;
  assertNoUnexpectedParentSymlink(path);
  const st = statRegularOrMissing(path);
  const ts = Math.floor(now);
  const writeFresh = (): void => {
    const fresh: AgentTokensStoreFile = {
      v: AGENT_TOKENS_VERSION,
      allowLegacyShared: true,
      strictAgentBinding: true,
      updatedAt: ts,
      tokens: [],
    };
    writeStoreAtomicStrict(path, JSON.stringify(fresh, null, 2) + "\n");
  };

  if (!st) {
    writeFresh();
    return { path, action: "created", tokenCount: 0 };
  }

  let file: AgentTokensStoreFile;
  try {
    // A store only its permissions keep from being read is not lost: give the owner access first.
    if ((st.mode & 0o600) !== 0o600) chmodSync(path, 0o600);
    file = parseStoreFile(JSON.parse(readStoreText(path, st.size)));
  } catch {
    const backupPath = join(dirname(path), `${unreadablePrefix(path)}${ts}`);
    try {
      copyFileSync(path, backupPath, constants.COPYFILE_EXCL);
      chmodSync(backupPath, 0o600);
    } catch {
      renameSync(path, backupPath); // cannot be read even now; the copy next to a missing store keeps it closed
    }
    writeFresh();
    return { path, action: "recovered_corrupt", backupPath, tokenCount: 0 };
  }
  file.allowLegacyShared = true;
  file.updatedAt = ts;
  writeStoreAtomicStrict(path, JSON.stringify(file, null, 2) + "\n");
  return { path, action: "updated", tokenCount: file.tokens.length };
}
