// Pure types, constants, and validation helpers for per-agent access tokens (Item #421 U7).
// Keep this file free of Node / DOM imports so server and browser client share identical rules.

import { agentIdentityKey, isValidBotName } from "./bot-name";

export const AGENT_TOKENS_VERSION = 1 as const;
export const AGENT_TOKENS_MAX = 64;
export const AGENT_TOKENS_MAX_BYTES = 128 * 1024;
export const AGENT_TOKEN_PREFIX = "sd_ag_";
export const AGENT_TOKEN_LABEL_MAX = 64;
export const AGENT_TOKEN_ID_RE = /^tok_[0-9a-f]{16}$/;
export const AGENT_TOKEN_HASH_RE = /^[0-9a-f]{64}$/;
export const AGENT_TOKEN_PREFIX_RE = /^sd_ag_[A-Za-z0-9_-]{4}$/;

export const AGENT_TOKEN_GRACE_HOURS_ALLOWED = [0, 1, 6, 24, 72, 168] as const;
export type AgentTokenGraceHours = (typeof AGENT_TOKEN_GRACE_HOURS_ALLOWED)[number];
export const AGENT_TOKEN_DEFAULT_GRACE_HOURS: AgentTokenGraceHours = 24;

export const AGENT_TOKEN_EXPIRY_PRESET_DAYS = [30, 90, 365] as const;
export const AGENT_TOKEN_MAX_EXPIRY_DAYS = 3650;

export const ALL_AGENT_TOKEN_SCOPES = ["asks", "chat", "lexicon", "clarify", "health"] as const;
export type AgentTokenScope = (typeof ALL_AGENT_TOKEN_SCOPES)[number];

/** Default scopes granted to a newly issued per-agent token (clarify management is opt-in). */
export const DEFAULT_AGENT_TOKEN_SCOPES: readonly AgentTokenScope[] = [
  "asks",
  "chat",
  "lexicon",
  "health",
];

export type AgentTokenStatus = "active" | "grace" | "expired" | "revoked";

export interface AgentTokenPolicy {
  /** Whether the legacy shared inbox token (`~/.swipedeck/inbox-token`) is still accepted. */
  allowLegacyShared: boolean;
  /** Whether per-agent tokens reject mismatched `agent` fields with 403 `agent_mismatch`. */
  strictAgentBinding: boolean;
}

export interface StoredAgentToken {
  id: string;
  agent: string;
  agentKey: string;
  label: string;
  tokenPrefix: string;
  tokenHash: string;
  scopes: AgentTokenScope[];
  createdAt: number;
  expiresAt: number | null;
  /** The length the expiry was chosen with (`null` = no expiry): what "the same again" means on rotation. */
  expiresInDays: number | null;
  previousHash: string | null;
  previousPrefix: string | null;
  graceUntil: number | null;
  revokedAt: number | null;
  lastUsedAt: number | null;
}

export interface AgentTokensStoreFile {
  v: 1;
  allowLegacyShared: boolean;
  strictAgentBinding: boolean;
  updatedAt: number;
  tokens: StoredAgentToken[];
}

/** Public view of an agent token returned to the browser UI. Never contains plaintext or hashes. */
export interface PublicAgentToken {
  id: string;
  agent: string;
  agentKey: string;
  label: string;
  tokenPrefix: string;
  maskedToken: string;
  scopes: AgentTokenScope[];
  createdAt: number;
  expiresAt: number | null;
  expiresInDays: number | null;
  previousPrefix: string | null;
  graceUntil: number | null;
  revokedAt: number | null;
  lastUsedAt: number | null;
  status: AgentTokenStatus;
}

export interface AgentTokensListResponse {
  ok: true;
  tokens: PublicAgentToken[];
  policy: AgentTokenPolicy;
  legacyConfigured: boolean;
  legacyForcedByEnv: boolean;
  legacyDisabledByEnv: boolean;
  readOnly: boolean;
  corrupt: boolean;
  serverTime: number;
}

export interface AgentTokenCreateResponse {
  ok: true;
  token: string;
  record: PublicAgentToken;
}

export interface AgentTokenRotateResponse {
  ok: true;
  token: string;
  record: PublicAgentToken;
}

export interface AgentTokenRevokeResponse {
  ok: true;
  record: PublicAgentToken;
}

export interface AgentTokenDeleteResponse {
  ok: true;
}

export interface AgentTokenPolicyResponse {
  ok: true;
  policy: AgentTokenPolicy;
}

export function defaultAgentTokenPolicy(): AgentTokenPolicy {
  return {
    allowLegacyShared: true,
    strictAgentBinding: true,
  };
}

export function isAgentTokenScope(value: unknown): value is AgentTokenScope {
  return typeof value === "string" && (ALL_AGENT_TOKEN_SCOPES as readonly string[]).includes(value);
}

export function isValidAgentTokenId(value: unknown): value is string {
  return typeof value === "string" && AGENT_TOKEN_ID_RE.test(value);
}

export function isValidAgentTokenGraceHours(value: unknown): value is AgentTokenGraceHours {
  return typeof value === "number" && (AGENT_TOKEN_GRACE_HOURS_ALLOWED as readonly number[]).includes(value);
}

/** Strips ASCII control characters, collapses whitespace, and caps at AGENT_TOKEN_LABEL_MAX. */
export function sanitizeAgentTokenLabel(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, AGENT_TOKEN_LABEL_MAX);
}

/**
 * Validates an agent name for token binding using the shared bot-name rule. The name is kept in NFC, so
 * a decomposed name is accepted and a disguised letter (the Kelvin sign for K) is shown as what it is.
 */
export function parseAgentTokenAgent(raw: unknown): { agent: string; agentKey: string } | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.normalize("NFC").trim();
  if (!trimmed || !isValidBotName(trimmed)) return null;
  const key = agentIdentityKey(trimmed);
  if (!key || key === "__proto__" || key === "constructor" || key === "prototype") return null;
  return { agent: trimmed, agentKey: key };
}

/** Validates and canonicalizes a non-empty scope array (ordered according to ALL_AGENT_TOKEN_SCOPES). */
export function parseAgentTokenScopes(raw: unknown): AgentTokenScope[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const set = new Set<AgentTokenScope>();
  for (const item of raw) {
    if (!isAgentTokenScope(item)) return null;
    set.add(item);
  }
  if (set.size === 0) return null;
  return ALL_AGENT_TOKEN_SCOPES.filter((s) => set.has(s));
}

/** Masks an agent token prefix for safe display (`sd_ag_9xK2••••`). */
export function maskAgentTokenPrefix(prefix: string): string {
  const clean = typeof prefix === "string" ? prefix.slice(0, 10) : AGENT_TOKEN_PREFIX;
  return `${clean}••••`;
}

/** Derives UI/API lifecycle status for a token record at `now`. */
export function deriveAgentTokenStatus(
  rec: Pick<StoredAgentToken, "revokedAt" | "expiresAt" | "graceUntil">,
  now: number = Date.now(),
): AgentTokenStatus {
  if (rec.revokedAt !== null) return "revoked";
  if (rec.expiresAt !== null && now >= rec.expiresAt) return "expired";
  if (rec.graceUntil !== null && now < rec.graceUntil) return "grace";
  return "active";
}

/** Converts a stored record to a safe public view (never includes hashes or plaintext). */
export function toPublicAgentToken(rec: StoredAgentToken, now: number = Date.now()): PublicAgentToken {
  const inGrace = rec.revokedAt === null && rec.graceUntil !== null && now < rec.graceUntil && rec.previousPrefix !== null;
  return {
    id: rec.id,
    agent: rec.agent,
    agentKey: rec.agentKey,
    label: rec.label,
    tokenPrefix: rec.tokenPrefix,
    maskedToken: maskAgentTokenPrefix(rec.tokenPrefix),
    scopes: rec.scopes.slice(),
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt,
    expiresInDays: rec.expiresInDays,
    previousPrefix: inGrace ? rec.previousPrefix : null,
    graceUntil: inGrace ? rec.graceUntil : null,
    revokedAt: rec.revokedAt,
    lastUsedAt: rec.lastUsedAt,
    status: deriveAgentTokenStatus(rec, now),
  };
}
