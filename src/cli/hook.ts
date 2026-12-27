// Execution-approval hook bridge (`swipeduck hook <claude|exec|snippet>`).
// Bridges Claude Code (PreToolUse / PermissionRequest) and generic CLI commands to SwipeDuck cards.
//
// Fail-safe invariant: on server unreachable, missing/bad token, HTTP error, invalid JSON,
// clarify, comment, cancel, or timeout, NEVER return `allow` (and NEVER execute `hook exec`).

import { envValue } from "../server/brand-env";
import { startupConfig } from "../server/config-env";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { InboxResolution } from "../server/inbox";
import { checkStatePath, resolveDataDir } from "../server/security";

export const DEFAULT_HOOK_TIMEOUT_SEC = 120;
export const HOOK_TIMEOUT_MIN_SEC = 5;
export const HOOK_TIMEOUT_MAX_SEC = 3600;
const SINGLE_WAIT_CAP_MS = 60_000;
/** A server or proxy that says "pending" at once, instead of holding the request, is asked again this much later. */
const PENDING_RETRY_MS = 1_000;
const SNIPPET_MAX_CHARS = 4000;

export const OPTION_ALLOW = "許可する";
export const OPTION_DENY = "拒否する";
export const OPTION_ASK = "端末側で確認する";

export const HOOK_USAGE = `Usage:
  swipeduck hook claude [--url <url>] [--timeout <sec>] [--on-timeout ask|deny] [--agent-name <name>]
  swipeduck hook exec [--url <url>] [--timeout <sec>] [--on-timeout deny] [--agent-name <name>] -- <cmd...>
  swipeduck hook snippet claude`;

export type HookDecision = "allow" | "deny" | "ask";
export type FallbackDecision = "ask" | "deny";

export interface ActionClassification {
  riskLevel: "low" | "high";
  reversible: boolean;
  reason?: string;
  summary: string;
  sanitizedSnippet: string;
  codeLang: string;
  codeLabel: string;
}

export interface ClaudeHookPayload {
  session_id?: string;
  hook_event_name?: "PreToolUse" | "PermissionRequest" | string;
  tool_name?: string;
  tool_input?: unknown;
  cwd?: string;
}

export interface HookDeps {
  env?: NodeJS.ProcessEnv;
  home?: string;
  root?: string;
  fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  readStdin?: () => Promise<string>;
  readToken?: () => string | null;
  spawn?: (argv: string[]) => Promise<number>;
  now?: () => number;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

// ---------------------------------------------------------------------------
// Secret redaction
// ---------------------------------------------------------------------------

/** Sanitizes secret-looking values to `<REDACTED>` before placing text into card code blocks. */
export function redactSecrets(input: string): string {
  let text = String(input ?? "");
  // URL embedded credentials: https://user:pass@host -> https://<REDACTED>:<REDACTED>@host
  text = text.replace(/\b(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, "$1<REDACTED>:<REDACTED>@");
  // Authorization headers: Bearer / Basic tokens
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/=]{6,}/gi, "$1 <REDACTED>");
  // Key-value assignments: *_TOKEN=..., *_KEY=..., *_SECRET=..., password=...
  text = text.replace(
    /(\b[A-Za-z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD|PASSWD|AUTH_TOKEN|ACCESS_TOKEN|API_KEY|PRIVATE_KEY|CREDENTIAL)[A-Za-z0-9_]*\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'`;|&)]+)/gi,
    "$1<REDACTED>",
  );
  // Well-known standalone secret token prefixes
  text = text.replace(/\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, "<REDACTED>");
  return text;
}

function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

function oneLine(text: string, max = 140): string {
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
  return clipText(clean, max);
}

// ---------------------------------------------------------------------------
// Pure risk classifier
// ---------------------------------------------------------------------------

interface ShellRiskRule {
  pattern: RegExp;
  reason: string;
}

const SHELL_HIGH_RISK_RULES: readonly ShellRiskRule[] = [
  {
    pattern: /(?:^|[;&|\s])rm\s+(?:[^;&|\n]*\s)?(?:-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*|-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*|--recursive\s+--force|--force\s+--recursive|-r\s+-f|-f\s+-r)(?:\s|$)/i,
    reason: "再帰的・強制ファイル削除（rm -rf）のため復元できない",
  },
  {
    pattern: /\bgit\s+push\b[^;&|\n]*(?:--force(?:-with-lease)?\b|\s-f\b)/i,
    reason: "リモート履歴を強制上書き（git push --force）するため元に戻せない",
  },
  {
    pattern: /\bgit\s+reset\s+--hard\b/i,
    reason: "作業ツリーと未コミット変更を破棄（git reset --hard）するため復元できない",
  },
  {
    pattern: /\bgit\s+clean\b[^;&|\n]*-[a-zA-Z]*f/i,
    reason: "未追跡ファイルを強制削除（git clean -f）するため復元できない",
  },
  {
    pattern: /(?:^|[;&|(\s])sudo(?:\s|$)/,
    reason: "特権昇格（sudo）でシステム全体に影響する操作のため戻せない",
  },
  {
    pattern: /\bchmod\b[^;&|\n]*(?:\b0?777\b|\ba\+rwx\b)/i,
    reason: "権限を全開放（chmod 777）しセキュリティ境界を緩めるため危険",
  },
  {
    pattern: /\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|python3?|node|bun)\b/i,
    reason: "リモートスクリプトを直接パイプ実行（curl/wget | sh）するため検証前に副作用が生じる",
  },
  {
    pattern: /(?:^|[;&|\s])dd\s+[^;&|\n]*(?:\bof=|\bif=)/i,
    reason: "ブロックデバイスやファイルを低レベル上書き（dd）するため復元できない",
  },
  {
    pattern: /(?:^|[;&|\s])mkfs(?:\.[a-z0-9]+)?\b/i,
    reason: "ファイルシステムを初期化（mkfs）するため全データが消失する",
  },
  {
    pattern: /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|DELETE\s+FROM|TRUNCATE\s+TABLE)\b/i,
    reason: "破壊的な SQL（DROP / DELETE / TRUNCATE）のためデータが戻せない",
  },
  {
    pattern: /\blaunchctl\s+bootout\b/i,
    reason: "常駐サービスを停止・解除（launchctl bootout）するため稼働中プロセスが中断される",
  },
];

interface PathRiskRule {
  test: (normalizedPath: string, base: string) => boolean;
  reason: string;
}

const SENSITIVE_PATH_RULES: readonly PathRiskRule[] = [
  {
    test: (_p, base) => /^\.env(?:\..+)?$/i.test(base),
    reason: "環境変数・秘密情報ファイル（.env）の変更は認証情報漏洩や動作破壊につながる",
  },
  {
    test: (p) => /(?:^|\/)\.ssh(?:\/|$)/i.test(p),
    reason: "SSH 鍵・設定ディレクトリ（~/.ssh）の変更はアクセス不能や鍵漏洩につながる",
  },
  {
    test: (_p, base) => /\.(?:pem|key|p12|pfx)$/i.test(base) || /^id_(?:rsa|ed25519|ecdsa)(?:\.pub)?$/i.test(base),
    reason: "秘密鍵・証明書ファイル（*.pem / *.key）の変更は戻せない",
  },
  {
    test: (p, base) =>
      /(?:^|\/)(?:\.aws\/credentials|\.gnupg\/|\.kube\/config|\.docker\/config\.json|\.npmrc|\.pypirc|\.netrc)$/i.test(p) ||
      /(?:^|\/)(?:inbox-token|credentials(?:\.[^/]+)?|service[-_]?account[^/]*\.json)$/i.test(p) ||
      /(?:secret|credential|private[-_]?key)/i.test(base),
    reason: "認証情報・シークレットファイルの変更はセキュリティ影響が大きい",
  },
  {
    test: (p) => /^\/etc(?:\/|$)/i.test(p) || /^\/System(?:\/|$)/.test(p),
    reason: "システム設定領域（/etc）の変更は環境全体に影響し戻せない",
  },
];

function checkSensitivePath(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/g, "/").trim();
  if (!normalized) return null;
  const base = basename(normalized);
  for (const rule of SENSITIVE_PATH_RULES) {
    if (rule.test(normalized, base)) return rule.reason;
  }
  return null;
}

const SHELL_TOOLS = new Set(["bash", "shell", "exec", "run_command", "terminal", "sh"]);
const FILE_TOOLS = new Set(["write", "edit", "multiedit", "notebookedit", "write_file", "edit_file", "delete_file", "create_file"]);

function extractCommand(toolInput: unknown): string {
  if (typeof toolInput === "string") return toolInput;
  if (toolInput && typeof toolInput === "object") {
    const rec = toolInput as Record<string, unknown>;
    for (const k of ["command", "cmd", "CommandLine", "script"]) {
      if (typeof rec[k] === "string" && rec[k]!.trim()) return rec[k]!;
    }
  }
  return "";
}

function extractFilePath(toolInput: unknown): string {
  if (toolInput && typeof toolInput === "object") {
    const rec = toolInput as Record<string, unknown>;
    for (const k of ["file_path", "path", "Path", "notebook_path", "target_file"]) {
      if (typeof rec[k] === "string" && rec[k]!.trim()) return rec[k]!;
    }
  }
  return "";
}

function formatFileSnippet(toolName: string, filePath: string, toolInput: unknown): string {
  const lines = [`# ${toolName}: ${filePath}`];
  if (toolInput && typeof toolInput === "object") {
    const rec = toolInput as Record<string, unknown>;
    if (typeof rec.old_string === "string" || typeof rec.new_string === "string") {
      if (typeof rec.old_string === "string") {
        for (const l of rec.old_string.split("\n").slice(0, 40)) lines.push(`- ${l}`);
      }
      if (typeof rec.new_string === "string") {
        for (const l of rec.new_string.split("\n").slice(0, 40)) lines.push(`+ ${l}`);
      }
    } else if (typeof rec.content === "string") {
      lines.push(rec.content);
    } else if (typeof rec.Content === "string") {
      lines.push(rec.Content);
    }
  }
  return lines.join("\n");
}

/**
 * Pure classifier for agent tool invocations.
 * Flags destructive shell commands and sensitive path writes as `reversible: false` with a reason,
 * and always redacts secret-looking values from snippets and summaries.
 */
export function classifyToolAction(toolName: string, toolInput: unknown): ActionClassification {
  const name = String(toolName || "Tool").trim() || "Tool";
  const lower = name.toLowerCase();

  if (SHELL_TOOLS.has(lower)) {
    const rawCmd = extractCommand(toolInput);
    const sanitizedCmd = clipText(redactSecrets(rawCmd || JSON.stringify(toolInput ?? {})), SNIPPET_MAX_CHARS);
    for (const rule of SHELL_HIGH_RISK_RULES) {
      if (rule.pattern.test(rawCmd)) {
        return {
          riskLevel: "high",
          reversible: false,
          reason: rule.reason,
          summary: `${name}: ${oneLine(sanitizedCmd, 100)}`,
          sanitizedSnippet: sanitizedCmd,
          codeLang: "bash",
          codeLabel: `${name} command`,
        };
      }
    }
    // Check if shell command writes/removes a sensitive path (e.g. `> .env`, `rm ~/.ssh/...`, `tee /etc/...`).
    const sensitivePathHit =
      /(?:>|>>|\brm\b|\bcp\b|\bmv\b|\btee\b|\bsed\s+-i|\bchmod\b|\bchown\b)[^;&|\n]*((?:~\/|\/)?(?:\.env(?:\.[A-Za-z0-9_.-]+)?|\.ssh\/[^\s;|&]+|etc\/[^\s;|&]+|[^\s;|&]+\.(?:pem|key)))/i.exec(
        rawCmd,
      );
    if (sensitivePathHit) {
      const target = sensitivePathHit[1]!;
      const pathReason = checkSensitivePath(target.startsWith("etc/") ? `/${target}` : target);
      if (pathReason) {
        return {
          riskLevel: "high",
          reversible: false,
          reason: pathReason,
          summary: `${name}: ${oneLine(sanitizedCmd, 100)}`,
          sanitizedSnippet: sanitizedCmd,
          codeLang: "bash",
          codeLabel: `${name} command`,
        };
      }
    }
    return {
      riskLevel: "low",
      reversible: true,
      summary: `${name}: ${oneLine(sanitizedCmd, 100)}`,
      sanitizedSnippet: sanitizedCmd,
      codeLang: "bash",
      codeLabel: `${name} command`,
    };
  }

  if (FILE_TOOLS.has(lower)) {
    const filePath = extractFilePath(toolInput);
    const reason = checkSensitivePath(filePath);
    const rawSnippet = filePath ? formatFileSnippet(name, filePath, toolInput) : JSON.stringify(toolInput ?? {}, null, 2);
    const sanitizedSnippet = clipText(redactSecrets(rawSnippet), SNIPPET_MAX_CHARS);
    const isDiff =
      toolInput !== null &&
      typeof toolInput === "object" &&
      ("old_string" in (toolInput as Record<string, unknown>) || "new_string" in (toolInput as Record<string, unknown>));
    return {
      riskLevel: reason ? "high" : "low",
      reversible: !reason,
      ...(reason ? { reason } : {}),
      summary: `${name}: ${oneLine(redactSecrets(filePath || "(unnamed file)"), 100)}`,
      sanitizedSnippet,
      codeLang: isDiff ? "diff" : "text",
      codeLabel: filePath ? oneLine(redactSecrets(basename(filePath)), 60) : `${name} input`,
    };
  }

  let formatted: string;
  try {
    formatted = typeof toolInput === "string" ? toolInput : JSON.stringify(toolInput ?? {}, null, 2);
  } catch {
    formatted = String(toolInput ?? "");
  }
  const sanitizedSnippet = clipText(redactSecrets(formatted), SNIPPET_MAX_CHARS);
  return {
    riskLevel: "low",
    reversible: true,
    summary: `${name}: ${oneLine(sanitizedSnippet, 100)}`,
    sanitizedSnippet,
    codeLang: "json",
    codeLabel: `${name} input`,
  };
}

// ---------------------------------------------------------------------------
// Config / token / URL helpers (never log or print the token)
// ---------------------------------------------------------------------------

export function resolveHookBaseUrl(flagUrl: string | true | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const raw = typeof flagUrl === "string" ? flagUrl.trim() : envValue("URL", env)?.trim();
  if (raw !== undefined) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error("invalid --url / SWIPEDUCK_URL (expected http:// or https:// URL)");
    }
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) {
      throw new Error("--url must be http(s) without credentials");
    }
    return parsed.origin;
  }
  const rawHost = envValue("HOST", env)?.trim() || "127.0.0.1";
  const host =
    rawHost === "0.0.0.0" || rawHost === "::"
      ? "127.0.0.1"
      : rawHost.includes(":") && !rawHost.startsWith("[")
        ? `[${rawHost}]`
        : rawHost;
  const port = Number(envValue("PORT", env) ?? 4177) || 4177;
  return `http://${host}:${port}`;
}

export function readHookInboxToken(env: NodeJS.ProcessEnv = process.env, home = homedir()): string | null {
  const fromEnv = envValue("INBOX_TOKEN", env)?.trim();
  if (fromEnv) return fromEnv;
  const tokenFile = checkStatePath(envValue("INBOX_TOKEN_FILE", env)?.trim() ?? join(resolveDataDir(env, home), "inbox-token"), "inbox token", home);
  try {
    return readFileSync(tokenFile, "utf8").trim() || null;
  } catch {
    return null;
  }
}

export function parseTimeoutSec(raw: string | true | undefined): number {
  if (raw === undefined) return DEFAULT_HOOK_TIMEOUT_SEC;
  if (raw === true) throw new Error("--timeout requires a number of seconds");
  const n = Number(raw);
  if (!Number.isFinite(n) || n < HOOK_TIMEOUT_MIN_SEC || n > HOOK_TIMEOUT_MAX_SEC) {
    throw new Error(`--timeout must be between ${HOOK_TIMEOUT_MIN_SEC} and ${HOOK_TIMEOUT_MAX_SEC} seconds`);
  }
  return Math.floor(n);
}

export function parseOnTimeout(raw: string | true | undefined, fallback: FallbackDecision): FallbackDecision {
  if (raw === undefined) return fallback;
  if (raw === "ask" || raw === "deny") return raw;
  throw new Error('--on-timeout must be "ask" or "deny"');
}

// ---------------------------------------------------------------------------
// Inbox approval round-trip & decision mapping
// ---------------------------------------------------------------------------

export interface ApprovalOutcome {
  decision: HookDecision;
  reason: string;
  askId?: string;
}

const VALID_WAIT_STATUSES = new Set(["pending", "answered", "clarify", "comment", "cancelled"]);
const CLEANUP_TIMEOUT_MS = 2_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError";
}

async function withDeadline<T>(
  deadlineMs: number,
  now: () => number,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const remainingMs = deadlineMs - now();
  if (remainingMs <= 0) {
    const err = new Error("SwipeDuck request deadline exceeded");
    err.name = "AbortError";
    throw err;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    const err = new Error("SwipeDuck request deadline exceeded");
    err.name = "AbortError";
    controller.abort(err);
  }, remainingMs);
  try {
    return await fn(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

export function mapResolutionToDecision(
  resolution: InboxResolution | null | undefined,
  fallback: FallbackDecision,
): ApprovalOutcome {
  if (!isPlainObject(resolution) || typeof resolution.status !== "string") {
    return { decision: fallback, reason: "SwipeDuck: no resolution returned (fail-safe fallback)" };
  }
  const memo = typeof resolution.note === "string" && resolution.note.trim() ? resolution.note.trim() : "";

  if (resolution.status === "answered") {
    const answers = (resolution as { answers?: unknown }).answers;
    if (!Array.isArray(answers) || answers.length === 0) {
      return { decision: fallback, reason: "SwipeDuck: malformed answer list (fail-safe fallback)" };
    }
    const first = answers[0];
    if (
      !isPlainObject(first) ||
      typeof first.option !== "number" ||
      !Number.isInteger(first.option) ||
      typeof first.label !== "string" ||
      first.label.length === 0
    ) {
      return { decision: fallback, reason: "SwipeDuck: malformed answer entry (fail-safe fallback)" };
    }
    if (first.option === 0 && first.label === OPTION_ALLOW) {
      return {
        decision: "allow",
        reason: memo ? `SwipeDuck で許可: ${memo}` : "SwipeDuck で許可されました",
      };
    }
    if (first.option === 1 && first.label === OPTION_DENY) {
      return {
        decision: "deny",
        reason: memo ? `SwipeDuck で拒否: ${memo}` : "SwipeDuck で拒否されました",
      };
    }
    if (first.option === 2 && first.label === OPTION_ASK) {
      return {
        decision: "ask",
        reason: memo ? `SwipeDuck: 端末側で確認 (${memo})` : "SwipeDuck: 端末側で確認が選択されました",
      };
    }
    return { decision: fallback, reason: "SwipeDuck: unexpected or mismatched answer option (fail-safe fallback)" };
  }

  if (resolution.status === "clarify") {
    const clarify = isPlainObject(resolution.clarify) ? resolution.clarify : null;
    const note = typeof clarify?.note === "string" && clarify.note.trim() ? clarify.note.trim() : "";
    const reasonText = typeof clarify?.reasonText === "string" && clarify.reasonText.trim() ? clarify.reasonText.trim() : "";
    const detail = note || reasonText || "補足要求";
    return {
      decision: fallback,
      reason: `SwipeDuck: 分からん（${detail}）のため許可せずフォールバック`,
    };
  }

  if (resolution.status === "comment") {
    const comment = isPlainObject(resolution.comment) ? resolution.comment : null;
    const chips = Array.isArray(comment?.chips) ? comment.chips.filter((c): c is string => typeof c === "string") : [];
    const text = typeof comment?.text === "string" ? comment.text : "";
    const parts = [...chips, text].filter((s) => s && s.trim());
    const commentText = parts.join(" / ");
    return {
      decision: fallback === "deny" ? "deny" : "ask",
      reason: commentText ? `SwipeDuck コメント: ${commentText}` : "SwipeDuck: コメント付きで保留されました",
    };
  }

  if (resolution.status === "cancelled") {
    return { decision: fallback, reason: "SwipeDuck: カードが取り下げられました" };
  }

  return { decision: fallback, reason: "SwipeDuck: unresolved status (fail-safe fallback)" };
}

async function requestSwipedeckApproval(opts: {
  baseUrl: string;
  token: string | null;
  agentName: string;
  title: string;
  decide: string;
  stopped: string;
  session?: string;
  classification: ActionClassification;
  timeoutSec: number;
  fallback: FallbackDecision;
  doFetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  now: () => number;
}): Promise<ApprovalOutcome> {
  if (!opts.token) {
    return { decision: opts.fallback, reason: "SwipeDuck inbox token not found (fail-safe fallback)" };
  }

  const startMs = opts.now();
  const deadlineMs = startMs + opts.timeoutSec * 1000;
  const authHeader = { Authorization: `Bearer ${opts.token}` };

  const allowOption: Record<string, unknown> = {
    label: OPTION_ALLOW,
    effect: opts.classification.reversible ? "このツール操作を実行する" : "高リスク操作を実行する",
    agentDoes: opts.classification.summary,
    youDo: "なし",
    reversible: opts.classification.reversible,
    ...(opts.classification.reason ? { why: opts.classification.reason } : {}),
  };

  const payload = {
    agent: opts.agentName,
    title: oneLine(opts.title, 200),
    decide: oneLine(opts.decide, 200),
    stopped: oneLine(opts.stopped, 200),
    ...(opts.classification.reversible
      ? { reassurance: "高リスクパターンは検出されませんでした。コード欄で実行内容を確認できます。" }
      : {}),
    question: `${opts.classification.summary} を実行してよいですか？`,
    options: [
      allowOption,
      {
        label: OPTION_DENY,
        effect: "このツール実行を中止する",
        agentDoes: "実行せずに拒否結果を返す",
        youDo: "なし",
        reversible: true,
      },
      {
        label: OPTION_ASK,
        effect: "ターミナル側の確認プロンプトへ戻す",
        agentDoes: "端末での確認を待つ",
        youDo: "ターミナルで確認する",
        reversible: true,
      },
    ],
    recommended: 0,
    code: [
      {
        label: opts.classification.codeLabel,
        lang: opts.classification.codeLang,
        content: opts.classification.sanitizedSnippet || "(empty)",
      },
    ],
    expiresAt: deadlineMs,
    ...(opts.session ? { session: oneLine(opts.session, 120) } : {}),
  };

  let askId = "";
  try {
    const createResult = await withDeadline(deadlineMs, opts.now, async (signal) => {
      const createRes = await opts.doFetch(`${opts.baseUrl}/api/inbox/asks`, {
        method: "POST",
        headers: { ...authHeader, "Content-Type": "application/json", "X-Swipedeck-Ask-Kind": "approval" },
        body: JSON.stringify(payload),
        signal,
      });
      if (!createRes.ok) {
        return { ok: false as const, status: createRes.status };
      }
      const created = (await createRes.json()) as unknown;
      return { ok: true as const, created };
    });
    if (!createResult.ok) {
      return {
        decision: opts.fallback,
        reason: `SwipeDuck returned HTTP ${createResult.status} on create (fail-safe fallback)`,
      };
    }
    if (
      !isPlainObject(createResult.created) ||
      createResult.created.ok !== true ||
      typeof createResult.created.id !== "string" ||
      !createResult.created.id
    ) {
      return { decision: opts.fallback, reason: "SwipeDuck returned invalid create response (fail-safe fallback)" };
    }
    askId = createResult.created.id;
  } catch (e) {
    if (isAbortError(e) || opts.now() >= deadlineMs) {
      return { decision: opts.fallback, reason: `SwipeDuck approval timed out after ${opts.timeoutSec}s` };
    }
    return { decision: opts.fallback, reason: "SwipeDuck server unreachable (fail-safe fallback)" };
  }

  // Long-poll until resolved or timeout (each wait request bounded by client-side AbortSignal deadline).
  let timedOut = false;
  try {
    while (opts.now() < deadlineMs) {
      const remainingMs = deadlineMs - opts.now();
      if (remainingMs <= 0) {
        timedOut = true;
        break;
      }
      const serverWaitMs = Math.max(1, Math.min(SINGLE_WAIT_CAP_MS, remainingMs));
      const sentAt = opts.now();
      const waitResult = await withDeadline(deadlineMs, opts.now, async (signal) => {
        const waitRes = await opts.doFetch(
          `${opts.baseUrl}/api/inbox/asks/${encodeURIComponent(askId)}/wait?timeoutMs=${serverWaitMs}`,
          {
            method: "GET",
            headers: { ...authHeader, Accept: "application/json" },
            signal,
          },
        );
        if (!waitRes.ok) {
          return { ok: false as const, status: waitRes.status };
        }
        const data = (await waitRes.json()) as unknown;
        return { ok: true as const, data };
      });
      if (!waitResult.ok) {
        return {
          decision: opts.fallback,
          reason: `SwipeDuck returned HTTP ${waitResult.status} while waiting (fail-safe fallback)`,
          askId,
        };
      }
      const data = waitResult.data;
      if (
        !isPlainObject(data) ||
        data.ok !== true ||
        typeof data.status !== "string" ||
        !VALID_WAIT_STATUSES.has(data.status) ||
        !isPlainObject(data.ask)
      ) {
        return {
          decision: opts.fallback,
          reason: "SwipeDuck returned invalid wait response (fail-safe fallback)",
          askId,
        };
      }
      if (data.status !== "pending") {
        const resolution = (data.ask as { resolution?: unknown }).resolution;
        if (!isPlainObject(resolution) || resolution.status !== data.status) {
          return {
            decision: opts.fallback,
            reason: "SwipeDuck returned invalid wait resolution (fail-safe fallback)",
            askId,
          };
        }
        return { ...mapResolutionToDecision(resolution as unknown as InboxResolution, opts.fallback), askId };
      }
      // Never past the time this wait was to take, so the deadline stays where it was.
      const pauseMs = Math.min(PENDING_RETRY_MS, serverWaitMs - (opts.now() - sentAt));
      if (pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
    }
    timedOut = true;
  } catch (e) {
    if (isAbortError(e) || opts.now() >= deadlineMs) {
      timedOut = true;
    } else {
      return { decision: opts.fallback, reason: "SwipeDuck wait interrupted or unreachable (fail-safe fallback)", askId };
    }
  }

  // Best-effort cancel timed-out approval card so stale execution prompts don't linger.
  if (timedOut) {
    const cleanupController = new AbortController();
    const cleanupTimer = setTimeout(() => cleanupController.abort(), CLEANUP_TIMEOUT_MS);
    try {
      await opts.doFetch(`${opts.baseUrl}/api/inbox/asks/${encodeURIComponent(askId)}`, {
        method: "DELETE",
        headers: authHeader,
        signal: cleanupController.signal,
      });
    } catch {
      /* ignore cleanup errors */
    } finally {
      clearTimeout(cleanupTimer);
    }
  }

  return { decision: opts.fallback, reason: `SwipeDuck approval timed out after ${opts.timeoutSec}s`, askId };
}

// ---------------------------------------------------------------------------
// Claude Code hook output formatting
// ---------------------------------------------------------------------------

export function formatClaudeHookOutput(
  eventName: string | undefined,
  decision: HookDecision,
  reason: string,
): Record<string, unknown> {
  if (eventName === "PermissionRequest") {
    return {
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: {
          behavior: decision,
          message: reason,
        },
      },
    };
  }
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: decision,
      permissionDecisionReason: reason,
    },
  };
}

/** Ready-to-paste `~/.claude/settings.json` hook snippet (never contains tokens). */
export function buildClaudeHookSnippet(root: string): string {
  const cli = join(resolve(root), "src", "cli.ts");
  return JSON.stringify(
    {
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash|Write|Edit",
            hooks: [
              {
                type: "command",
                command: `bun ${cli} hook claude --timeout 120 --on-timeout ask`,
                timeout: 130,
              },
            ],
          },
        ],
      },
    },
    null,
    2,
  );
}

async function readDefaultStdin(): Promise<string> {
  return new Response(Bun.stdin.stream()).text();
}

async function defaultSpawn(argv: string[]): Promise<number> {
  const proc = Bun.spawn(argv, { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  return proc.exited;
}

// ---------------------------------------------------------------------------
// Flag parsing for `swipeduck hook ...` (preserves everything after `--`)
// ---------------------------------------------------------------------------

const HOOK_VALUE_FLAGS = new Set(["url", "timeout", "on-timeout", "agent-name"]);

function parseHookTail(args: string[]): {
  subcommand: string | undefined;
  flags: Record<string, string | true>;
  positionals: string[];
  execCmd: string[];
} {
  const [subcommand, ...tail] = args;
  const flags: Record<string, string | true> = {};
  const positionals: string[] = [];
  let execCmd: string[] = [];

  for (let i = 0; i < tail.length; i++) {
    const a = tail[i]!;
    if (a === "--") {
      execCmd = tail.slice(i + 1);
      break;
    }
    if (!a.startsWith("--")) {
      positionals.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    if (eq > 0) {
      flags[a.slice(2, eq)] = a.slice(eq + 1);
    } else if (tail[i + 1] !== undefined && tail[i + 1] !== "--" && !tail[i + 1]!.startsWith("--") && HOOK_VALUE_FLAGS.has(a.slice(2))) {
      flags[a.slice(2)] = tail[++i]!;
    } else {
      flags[a.slice(2)] = true;
    }
  }
  return { subcommand, flags, positionals, execCmd };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function runHook(args: string[], deps: HookDeps = {}): Promise<number> {
  const env = { ...(deps.env ?? process.env) };
  const home = deps.home ?? homedir();
  const root = deps.root ?? resolve(import.meta.dir, "../..");
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const out = deps.out ?? ((l: string) => console.log(l));
  const err = deps.err ?? ((l: string) => process.stderr.write(`${l}\n`));
  const readStdin = deps.readStdin ?? readDefaultStdin;
  const getToken = deps.readToken ?? (() => readHookInboxToken(env, home));
  const doSpawn = deps.spawn ?? defaultSpawn;

  const { subcommand, flags, positionals, execCmd } = parseHookTail(args);

  if (!subcommand || subcommand === "help" || subcommand === "--help" || subcommand === "-h") {
    out(HOOK_USAGE);
    return 0;
  }

  if (subcommand === "snippet") {
    const target = positionals[0] ?? "claude";
    if (target !== "claude") {
      err(`unsupported snippet target "${target}" (supported: claude)`);
      return 2;
    }
    out(buildClaudeHookSnippet(root));
    return 0;
  }

  if (subcommand === "claude") {
    let fallback: FallbackDecision;
    let timeoutSec: number;
    let baseUrl: string;
    try {
      fallback = parseOnTimeout(flags["on-timeout"], "ask");
      timeoutSec = parseTimeoutSec(flags.timeout);
    } catch (e) {
      err((e as Error).message);
      out(JSON.stringify(formatClaudeHookOutput("PreToolUse", "ask", `SwipeDuck hook config error: ${(e as Error).message}`)));
      return 2;
    }

    let payload: ClaudeHookPayload;
    try {
      const rawStdin = await readStdin();
      const parsed = JSON.parse(rawStdin);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("stdin must be a JSON object");
      payload = parsed as ClaudeHookPayload;
    } catch {
      out(JSON.stringify(formatClaudeHookOutput("PreToolUse", fallback, "SwipeDuck: invalid hook stdin JSON (fail-safe fallback)")));
      return 0;
    }

    const eventName = payload.hook_event_name === "PermissionRequest" ? "PermissionRequest" : "PreToolUse";
    // Startup can reject the data root or credentials. Claude needs a decision
    // for the actual event even then, before any token read or network call.
    try {
      startupConfig(env);
      baseUrl = resolveHookBaseUrl(flags.url, env);
    } catch (e) {
      err((e as Error).message);
      out(JSON.stringify(formatClaudeHookOutput(eventName, fallback, "SwipeDuck: hook configuration unavailable")));
      return 0;
    }
    const toolName = typeof payload.tool_name === "string" && payload.tool_name.trim() ? payload.tool_name.trim() : "Tool";
    const classification = classifyToolAction(toolName, payload.tool_input);
    const agentName =
      (typeof flags["agent-name"] === "string" && flags["agent-name"].trim()) ||
      envValue("AGENT_NAME", env)?.trim() ||
      "Claude Code";

    const outcome = await requestSwipedeckApproval({
      baseUrl,
      token: getToken(),
      agentName,
      title: `実行許可: ${toolName}`,
      decide: `${classification.summary} の実行を許可するか`,
      stopped: `${agentName} のツール実行が承認待ちで停止中`,
      session: payload.session_id,
      classification,
      timeoutSec,
      fallback,
      doFetch,
      now,
    });

    out(JSON.stringify(formatClaudeHookOutput(eventName, outcome.decision, outcome.reason)));
    return 0;
  }

  if (subcommand === "exec") {
    try {
      startupConfig(env);
    } catch (e) {
      err(`[swipeduck hook exec] blocked: ${(e as Error).message}`);
      return 126;
    }
    if (execCmd.length === 0) {
      err("missing command after `--`");
      out(HOOK_USAGE);
      return 2;
    }
    let fallback: FallbackDecision;
    let timeoutSec: number;
    let baseUrl: string;
    try {
      fallback = parseOnTimeout(flags["on-timeout"], "deny");
      timeoutSec = parseTimeoutSec(flags.timeout);
      baseUrl = resolveHookBaseUrl(flags.url, env);
    } catch (e) {
      err((e as Error).message);
      return 2;
    }

    const cmdDisplay = execCmd.join(" ");
    const classification = classifyToolAction("exec", { command: cmdDisplay });
    const agentName =
      (typeof flags["agent-name"] === "string" && flags["agent-name"].trim()) ||
      envValue("AGENT_NAME", env)?.trim() ||
      "CLI Exec";

    const outcome = await requestSwipedeckApproval({
      baseUrl,
      token: getToken(),
      agentName,
      title: `コマンド実行許可: ${oneLine(execCmd[0]!, 80)}`,
      decide: `${classification.summary} を実行するか`,
      stopped: "コマンド実行が SwipeDuck 承認待ち",
      classification,
      timeoutSec,
      fallback,
      doFetch,
      now,
    });

    if (outcome.decision !== "allow") {
      err(`[swipeduck hook exec] blocked (${outcome.decision}): ${outcome.reason}`);
      return 126;
    }

    return doSpawn(execCmd);
  }

  err(`unknown hook subcommand: ${subcommand}`);
  out(HOOK_USAGE);
  return 2;
}
