#!/usr/bin/env bun
// swipeduck — zero-dependency command line for SwipeDuck.
//
//   swipeduck start [--host H] [--port N] [--demo] [--open]   run the server (reads <data dir>/config.env)
//   swipeduck mcp                                             stdio MCP bridge (for Claude Code, Codex, Cursor…)
//   swipeduck doctor                                          check the setup; prints MCP config snippets
//   swipeduck token [--print]                                 inbox token file status (raw token only with --print)
//   swipeduck qr [--url <url>]                                print a terminal QR for the sanitized server origin
//   swipeduck demo-share [--port 4179] [--minutes 30]         start an isolated 30-min LAN guest demo with QR
//   swipeduck service <install|uninstall|restart|status>      manage macOS LaunchAgent background service
//   swipeduck hook <claude|exec|snippet>                      execution-approval bridge for Claude Code / CLI
//   swipeduck chat-repair <list|undo|clean|merge-follow-ups>  chat ledger repairs: undo, backups, before a rollback
//
// Secrets: no command prints the inbox token or a config.env value unless `token --print` asks for it.

import { envValue } from "./server/brand-env";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { runHook } from "./cli/hook";
import { runService } from "./cli/service";
import { BotAvatars } from "./server/bot-avatars";
import { inspectAgentTokensStore, recoverAgentTokensLegacy } from "./server/agent-tokens";
import { loadConfigEnv, resolveConfigEnvPath, startupConfig } from "./server/config-env";
import { clampDemoShareMinutes, DEFAULT_DEMO_SHARE_MINUTES, DEFAULT_DEMO_SHARE_PORT, DemoShareManager, type DemoShareManagerOptions } from "./server/demo-share";
import { formatDisplayPath, Lexicon, resolveLexiconPath } from "./server/lexicon";
import { checkStatePath, buildAllowedHosts, checkInboxTokenValue, classifyConnectReachability, isLoopbackHost, parsePublicUrl, resolveDataDir } from "./server/security";
import { MCP_TOKEN_PLACEHOLDER } from "./shared/mcp-guide";
import { renderQrTerminal } from "./shared/qr";
import type { DemoShareStatusResponse } from "./shared/types";

export const ROOT = resolve(import.meta.dir, "..");
const VERSION = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version?: string }).version ?? "0.0.0";
export const TOKEN_PLACEHOLDER = MCP_TOKEN_PLACEHOLDER;

export const USAGE = `swipeduck ${VERSION}

Usage:
  swipeduck start [--host <host>] [--port <port>] [--demo] [--open]
  swipeduck mcp
  swipeduck doctor
  swipeduck token [--print]
  swipeduck token recovery --enable-legacy
  swipeduck qr [--url <url>]
  swipeduck demo-share [--port <port>] [--minutes <1-60>]
  swipeduck service <install|uninstall|restart|status> [--label <label>] [--dry-run]
  swipeduck hook <claude|exec|snippet> [options]
  swipeduck chat-repair <list|undo <record>|clean [--keep <n>] [--yes]|merge-follow-ups>
  swipeduck help

Settings: environment variables or <data dir>/config.env (SWIPEDUCK_* keys).\nLegacy swipedeck and SWIPEDECK_* are supported. Existing ~/.swipedeck data stays in place.`;

type Out = (line: string) => void;

export interface ParsedArgs {
  command: string;
  flags: Record<string, string | true>;
  rest: string[];
}

const VALUE_FLAGS = new Set(["host", "port", "url", "label", "timeout", "on-timeout", "agent-name", "minutes", "keep", "ledger"]);

/** `--key value`, `--key=value` and bare `--flag`. Stops parsing flags after `--`. Unknown flags are kept; commands validate their own. */
export function parseArgs(argv: string[]): ParsedArgs {
  const [command = "help", ...tail] = argv;
  const flags: Record<string, string | true> = {};
  const rest: string[] = [];
  for (let i = 0; i < tail.length; i++) {
    const a = tail[i]!;
    if (a === "--") {
      rest.push(...tail.slice(i + 1));
      break;
    }
    if (!a.startsWith("--")) {
      rest.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
    else if (tail[i + 1] !== undefined && tail[i + 1] !== "--" && !tail[i + 1]!.startsWith("--") && VALUE_FLAGS.has(a.slice(2))) flags[a.slice(2)] = tail[++i]!;
    else flags[a.slice(2)] = true;
  }
  return { command, flags, rest };
}

// ---------------------------------------------------------------------------
// token
// ---------------------------------------------------------------------------

export interface TokenStatus {
  source: "env" | "file";
  path: string;
  exists: boolean;
  /** Octal mode, e.g. "600" (file only). */
  mode?: string;
  modeOk?: boolean;
  symlink?: boolean;
  /** True when the token path exists and is a regular file (not a symlink, directory, or socket). */
  regular?: boolean;
  created?: string;
  /** Length only; never the token. */
  length?: number;
  problem?: string;
}

export function tokenPath(env: NodeJS.ProcessEnv = process.env): string {
  return checkStatePath(envValue("INBOX_TOKEN_FILE", env)?.trim() ?? join(resolveDataDir(env), "inbox-token"), "inbox token");
}

/** Inspects the inbox token without minting it and without returning its value. */
export function inspectToken(env: NodeJS.ProcessEnv = process.env): TokenStatus {
  const fromEnv = envValue("INBOX_TOKEN", env)?.trim();
  const path = tokenPath(env);
  if (fromEnv) {
    const problem = checkInboxTokenValue(fromEnv);
    return { source: "env", path, exists: true, length: fromEnv.length, ...(problem ? { problem } : {}) };
  }
  if (!existsSync(path)) return { source: "file", path, exists: false };
  const st = lstatSync(path);
  const regular = !st.isSymbolicLink() && st.isFile();
  const status: TokenStatus = { source: "file", path, exists: true, symlink: st.isSymbolicLink(), regular, mode: (st.mode & 0o777).toString(8), modeOk: (st.mode & 0o077) === 0, created: new Date(st.birthtimeMs || st.mtimeMs).toISOString() };
  if (!regular) return { ...status, problem: "the token file must be a regular file (not a symlink)" };
  let value = "";
  try {
    value = readFileSync(path, "utf8").trim();
    status.length = value.length;
  } catch {
    status.problem = "the token file is not readable";
  }
  if (!status.problem && !status.modeOk) status.problem = `permissions are ${status.mode}; expected 600 (the server fixes this on start)`;
  if (!status.problem) {
    const tokenProblem = checkInboxTokenValue(value, "inbox token file");
    if (tokenProblem) status.problem = tokenProblem;
  }
  return status;
}

function tokenFailure(err: Out, recovery: boolean, reason: string): number {
  err(`token${recovery ? " recovery" : ""} failed: ${reason}`);
  if (/hard link/.test(reason)) {
    err("Check the file’s other links. Keep only the intended private file before retrying.");
  } else if (/unexpected owner/.test(reason)) {
    err("Verify the file owner and select a private store owned by your account before retrying.");
  } else if (/symlink|regular file/.test(reason)) {
    err("SwipeDuck never follows a link here. Move the link away (or point SWIPEDUCK_DATA_DIR at the real folder), then run this command again.");
  }
  return 1;
}

export function runToken(
  flags: Record<string, string | true>,
  out: Out,
  sourceEnv: NodeJS.ProcessEnv = process.env,
  err: Out = (l) => process.stderr.write(`${l}\n`),
  rest: string[] = [],
): number {
  const home = homedir();
  // Report the same recovery guidance whether startup or the store itself
  // refused the file. Never attempt a repair on an unvalidated path.
  const env = { ...sourceEnv };
  try {
    startupConfig(env);
  } catch (e) {
    return tokenFailure(err, rest[0] === "recovery", (e as Error).message);
  }
  if (rest[0] === "recovery") {
    if (flags["enable-legacy"] !== true) {
      err("Usage: swipeduck token recovery --enable-legacy");
      return 2;
    }
    try {
      const res = recoverAgentTokensLegacy(env);
      const display = formatDisplayPath(res.path, home);
      if (res.action === "recovered_corrupt") {
        out(`agent tokens store: ${display} (unreadable file kept as ${formatDisplayPath(res.backupPath!, home)})`);
        out("the per-agent tokens in it are lost: issue new ones in Settings after the restart");
        out("recovery complete: clean store created with allowLegacyShared=true (restart SwipeDuck to apply)");
      } else if (res.action === "created") {
        out(`agent tokens store: ${display} (created 0600)`);
        out("recovery complete: allowLegacyShared=true (restart SwipeDuck to apply)");
      } else {
        out(`agent tokens store: ${display} (${res.tokenCount} token record(s) preserved)`);
        out("recovery complete: allowLegacyShared=true (restart SwipeDuck to apply)");
      }
      if (["1", "true"].includes(envValue("DISABLE_LEGACY_TOKEN", env)?.trim().toLowerCase() ?? "")) {
        out("note: SWIPEDUCK_DISABLE_LEGACY_TOKEN is still set, so the shared token stays refused until you remove it");
      }
      return 0;
    } catch (e) {
      return tokenFailure(err, true, (e as Error).message);
    }
  }
  if (rest.length > 0) {
    err(`unknown token subcommand: ${rest[0]} (expected: swipeduck token [--print] or swipeduck token recovery --enable-legacy)`);
    return 2;
  }
  const st = inspectToken(env);
  if (st.source === "env") {
    out(`inbox token: from SWIPEDUCK_INBOX_TOKEN (${st.length} chars)${st.problem ? ` — ${st.problem}` : ""}`);
  } else {
    out(`inbox token file: ${formatDisplayPath(st.path, home)}`);
    if (!st.exists) {
      out("status: not created yet — run `swipeduck start` once to mint it (0600)");
      return 1;
    }
    out(`status: exists, permissions ${st.mode}${st.modeOk ? " (ok)" : " (too open)"}, created ${st.created}, ${st.length ?? 0} chars`);
    if (st.problem) out(`problem: ${st.problem}`);
  }
  if (flags.print === true) {
    if (st.source === "env") {
      const raw = envValue("INBOX_TOKEN", env)?.trim() ?? "";
      if (!raw || st.problem) {
        err(`refusing --print: ${st.problem ?? "SWIPEDUCK_INBOX_TOKEN is empty"}`);
        return 1;
      }
      out(raw);
    } else {
      if (!st.exists || st.symlink || !st.regular || st.problem) {
        err(`refusing --print: ${st.problem ?? "the token file must be a readable regular file"}`);
        return 1;
      }
      let raw = "";
      try {
        raw = readFileSync(st.path, "utf8").trim();
      } catch (e) {
        err(`refusing --print: could not read token file (${(e as Error).message})`);
        return 1;
      }
      if (!raw) {
        err("refusing --print: the token file is empty");
        return 1;
      }
      out(raw);
    }
  } else {
    out("(the token itself is not shown; add --print to print it)");
  }
  return st.problem ? 1 : 0;
}

// ---------------------------------------------------------------------------
// doctor
// ---------------------------------------------------------------------------

export interface DoctorOptions {
  startupError?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  root?: string;
  fetch?: typeof fetch;
  /** Health probe timeout (ms). */
  timeoutMs?: number;
}

/** Copy-pasteable MCP client configs. The token is always the placeholder, never the real value. */
export function mcpSnippets(root: string, baseUrl: string): string[] {
  const cli = join(root, "src", "cli.ts");
  const url = `${baseUrl}/mcp`;
  return [
    "Claude Code (stdio):",
    `  claude mcp add swipeduck -- bun ${cli} mcp`,
    "Claude Code (Streamable HTTP):",
    `  claude mcp add --transport http swipeduck ${url} --header "Authorization: Bearer ${TOKEN_PLACEHOLDER}"`,
    "Codex (~/.codex/config.toml):",
    "  [mcp_servers.swipeduck]",
    '  command = "bun"',
    `  args = ["${cli}", "mcp"]`,
    "Cursor (.cursor/mcp.json, stdio):",
    `  { "mcpServers": { "swipeduck": { "command": "bun", "args": ["${cli}", "mcp"] } } }`,
    "Cursor (.cursor/mcp.json, Streamable HTTP):",
    `  { "mcpServers": { "swipeduck": { "url": "${url}", "headers": { "Authorization": "Bearer ${TOKEN_PLACEHOLDER}" } } } }`,
  ];
}

function modeOf(path: string): string {
  return (statSync(path).mode & 0o777).toString(8);
}

function inspectDoctorState(env: NodeJS.ProcessEnv, home: string, out: Out, ok: Out, warn: Out, bad: Out) {
  const show = (p: string) => formatDisplayPath(p, home);
  const dataDir = resolveDataDir(env, home);
  if (!existsSync(dataDir)) warn(`${show(dataDir)} does not exist yet (created 0700 on first start)`);
  else {
    const m = modeOf(dataDir);
    if ((statSync(dataDir).mode & 0o077) === 0) ok(`${show(dataDir)} (mode ${m})`);
    else warn(`${show(dataDir)} is mode ${m}; 700 is recommended (chmod 700 ${show(dataDir)})`);
  }

  out("");
  out("config.env");
  try {
    const cfgPath = resolveConfigEnvPath(env);
    if (!existsSync(cfgPath)) ok(`${show(cfgPath)} not present (optional)`);
    else {
      // Parsed into a scratch copy: doctor reports key names only and never changes its own env.
      const scratch: NodeJS.ProcessEnv = { ...env };
      const r = loadConfigEnv(cfgPath, scratch);
      if (r.error) bad(`${show(cfgPath)}: ${r.error}`);
      else ok(`${show(cfgPath)}: ${r.applied.length + r.skipped.length} key(s)${r.applied.length + r.skipped.length ? ` (${[...r.applied, ...r.skipped].join(", ")})` : ""}; values not shown`);
      if (r.skipped.some((k) => !/^SWIPE(?:DECK|DUCK)_/.test(k))) warn("only SWIPEDUCK_* or SWIPEDECK_* keys are applied from config.env");
    }
  } catch (e) {
    bad(`config.env: ${(e as Error).message}`);
  }

  out("");
  out("Inbox token");
  const tok = inspectToken(env);
  if (tok.source === "env") {
    if (tok.problem) bad(`SWIPEDUCK_INBOX_TOKEN: ${tok.problem}`);
    else ok(`from SWIPEDUCK_INBOX_TOKEN (${tok.length} chars; value not shown)`);
  } else if (!tok.exists) warn(`${show(tok.path)} not created yet (minted 0600 on first \`swipeduck start\`)`);
  else if (tok.problem) bad(`${show(tok.path)}: ${tok.problem}`);
  else ok(`${show(tok.path)} (mode ${tok.mode}, ${tok.length} chars; value not shown)`);

  out("");
  out("Agent tokens");
  try {
    const at = inspectAgentTokensStore(env);
    if (!at.exists && !at.corrupt) {
      ok(`${show(at.path)} not created yet (per-agent tokens optional; legacy shared token allowed)`);
    } else if (at.corrupt || at.problem) {
      bad(`${show(at.path)}: ${at.problem ?? "corrupt store"}`);
    } else {
      const graceNote = at.graceCount ? `, ${at.graceCount} rotating` : "";
      ok(
        `${show(at.path)} (mode ${at.mode}, ${at.activeCount ?? 0} active / ${at.totalCount ?? 0} total${graceNote}, ` +
          `legacy=${at.allowLegacyShared ? "on" : "off"}, strict=${at.strictAgentBinding ? "on" : "off"}; values/hashes not shown)`,
      );
    }
    const allowEnv = envValue("ALLOW_LEGACY_TOKEN", env)?.trim().toLowerCase();
    const disableEnv = envValue("DISABLE_LEGACY_TOKEN", env)?.trim().toLowerCase();
    if (allowEnv === "1" || allowEnv === "true") {
      warn("SWIPEDUCK_ALLOW_LEGACY_TOKEN=1 is set (emergency legacy shared token override active)");
    } else if (disableEnv === "1" || disableEnv === "true") {
      ok("SWIPEDUCK_DISABLE_LEGACY_TOKEN=1 is set (legacy shared token disabled by env)");
    }
  } catch (e) {
    bad(`agent tokens: ${(e as Error).message}`);
  }

  out("");
  out("Lexicon");
  try {
    const p = resolveLexiconPath(envValue("LEXICON_PATH", env), home, env);
    if (!existsSync(p)) ok(`${show(p)} (not created yet; written on the first 分からん)`);
    else ok(`${show(p)}: ${new Lexicon(p).entries().length} word(s)`);
  } catch (e) {
    bad(`lexicon: ${(e as Error).message}`);
  }
}

/** Checks the setup and prints a report. Returns the exit code (0 = no problems). Never prints secrets. */
export async function runDoctor(out: Out, opts: DoctorOptions = {}): Promise<number> {
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const root = opts.root ?? ROOT;
  const doFetch = opts.fetch ?? fetch;
  let problems = 0;
  const ok = (msg: string) => out(`  ok    ${msg}`);
  const warn = (msg: string) => out(`  warn  ${msg}`);
  const bad = (msg: string) => {
    problems++;
    out(`  FAIL  ${msg}`);
  };

  out(`swipeduck doctor (${VERSION})`);
  out("");
  out("Data directory");
  if (opts.startupError) {
    bad(`startup: ${opts.startupError}`);
    warn("Skipping config.env, Inbox token, Agent tokens and Lexicon inspection until startup validation succeeds.");
  } else {
    try {
      inspectDoctorState(env, home, out, ok, warn, bad);
    } catch (e) {
      bad((e as Error).message);
    }
  }

  out("");
  out("Build");
  for (const rel of ["public/dist/app.js", "public/skin-init.js"]) {
    if (existsSync(join(root, rel))) ok(rel);
    else bad(`${rel} missing — run \`bun run build\``);
  }

  out("");
  out("Server");
  const rawHost = envValue("HOST", env)?.trim() || "127.0.0.1";
  const host = rawHost === "0.0.0.0" || rawHost === "::" ? "127.0.0.1" : rawHost.includes(":") && !rawHost.startsWith("[") ? `[${rawHost}]` : rawHost;
  const port = Number(envValue("PORT", env) ?? 4177) || 4177;
  const base = `http://${host}:${port}`;
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 1500);
    const r = await doFetch(`${base}/api/health`, { signal: ctl.signal, headers: { accept: "application/json" } });
    clearTimeout(timer);
    const h = (await r.json().catch(() => ({}))) as { ok?: boolean; version?: string; providers?: { orca?: boolean; inbox?: boolean }; inboxPending?: number };
    if (r.ok && h.ok) ok(`${base} is up (version ${h.version ?? "?"}; orca=${h.providers?.orca ?? "?"} inbox=${h.providers?.inbox ?? "?"}; ${h.inboxPending ?? 0} pending)`);
    else warn(`${base} answered ${r.status}${h.ok === false ? " (self-test failed: run `bun run build`)" : ""}`);
  } catch {
    warn(`${base} is not running (start it with \`swipeduck start\`)`);
  }

  out("");
  out("MCP client config (replace the placeholder with the contents of <data dir>/inbox-token):");
  for (const line of mcpSnippets(root, base)) out(`  ${line}`);
  out("");
  out(problems ? `${problems} problem(s) found.` : "No problems found.");
  return problems ? 1 : 0;
}

// ---------------------------------------------------------------------------
// qr
// ---------------------------------------------------------------------------

/** Sanitizes a URL to its canonical http(s) origin only (strips path, query, hash; refuses userinfo). */
export function sanitizeQrOrigin(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) {
    throw new Error("URL must be a valid http(s) URL");
  }
  if (/^https?:\/\/[^/?#]*@/i.test(trimmed)) {
    throw new Error("URL must not contain credentials or userinfo");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("URL must be a valid http(s) URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("URL must use http: or https:");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URL must not contain credentials or userinfo");
  }
  return parsed.origin;
}

/** Resolves the default live QR URL for `swipeduck qr` when `--url` is omitted. */
export function resolveCliQrUrl(env: NodeJS.ProcessEnv = process.env): string {
  const pub = parsePublicUrl(envValue("PUBLIC_URL", env));
  if (pub) return pub;

  const envUrlRaw = envValue("URL", env)?.trim();
  const envUrlOrigin = parsePublicUrl(envUrlRaw);
  if (envUrlOrigin) {
    const h = new URL(envUrlOrigin).hostname.toLowerCase();
    if (!isLoopbackHost(h)) return envUrlOrigin;
  }

  const allowed = [...buildAllowedHosts(envValue("ALLOWED_HOSTS", env) ?? "")];
  const tsHost = allowed.find((h) => !isLoopbackHost(h) && h.length > 7 && h.endsWith(".ts.net"));
  if (tsHost) {
    try {
      return new URL(`https://${tsHost}`).origin;
    } catch {
      /* ignore malformed entry */
    }
  }
  const remoteHost = allowed.find((h) => !isLoopbackHost(h));
  if (remoteHost) {
    const hostPart = remoteHost.includes(":") && !remoteHost.startsWith("[") ? `[${remoteHost}]` : remoteHost;
    try {
      return new URL(`https://${hostPart}`).origin;
    } catch {
      /* ignore malformed entry */
    }
  }

  if (envUrlRaw) return envUrlRaw;
  const rawHost = envValue("HOST", env)?.trim() || "127.0.0.1";
  const host = rawHost === "0.0.0.0" || rawHost === "::" ? "127.0.0.1" : rawHost.includes(":") && !rawHost.startsWith("[") ? `[${rawHost}]` : rawHost;
  const port = Number(envValue("PORT", env) ?? 4177) || 4177;
  return `http://${host}:${port}`;
}

export function runQr(
  flags: Record<string, string | true>,
  out: Out,
  env: NodeJS.ProcessEnv = process.env,
  err: Out = (l) => process.stderr.write(`${l}\n`),
): number {
  if (flags.url === true) {
    err("--url requires an http(s) URL");
    return 2;
  }
  const raw = typeof flags.url === "string" ? flags.url : resolveCliQrUrl(env);

  let origin: string;
  try {
    origin = sanitizeQrOrigin(raw);
  } catch (e) {
    err(`invalid URL: ${(e as Error).message}`);
    return 2;
  }

  let qr: string;
  try {
    qr = renderQrTerminal(origin);
  } catch (e) {
    err(`could not render QR: ${(e as Error).message}`);
    return 1;
  }

  const { reachability, requiresTailscale } = classifyConnectReachability(origin);
  out(origin);
  out("URL only — never contains tokens or credentials");
  if (requiresTailscale) {
    if (reachability === "tailscale") {
      out("Tailscale required — only phones signed into your Tailscale tailnet can connect");
    } else {
      out("Tailscale required — 127.0.0.1 is reachable on this Mac only (set SWIPEDUCK_PUBLIC_URL for Tailscale, or run `swipeduck demo-share` for Wi-Fi guest demo)");
    }
  }
  out("");
  out(qr);
  return 0;
}

// ---------------------------------------------------------------------------
// demo-share
// ---------------------------------------------------------------------------

export interface RunDemoShareOptions {
  managerOptions?: DemoShareManagerOptions;
  onStarted?: (manager: DemoShareManager, status: DemoShareStatusResponse) => void;
}

export async function runDemoShare(
  flags: Record<string, string | true>,
  out: Out,
  err: Out = (l) => process.stderr.write(`${l}\n`),
  opts: RunDemoShareOptions = {},
): Promise<number> {
  let port = DEFAULT_DEMO_SHARE_PORT;
  if (flags.port !== undefined) {
    if (flags.port === true) {
      err("--port requires an integer 0-65535");
      return 2;
    }
    const parsed = Number(flags.port);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
      err("--port must be an integer 0-65535");
      return 2;
    }
    port = parsed;
  }

  let minutes = DEFAULT_DEMO_SHARE_MINUTES;
  if (flags.minutes !== undefined) {
    if (flags.minutes === true) {
      err("--minutes requires a number (1-60)");
      return 2;
    }
    const parsed = Number(flags.minutes);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      err("--minutes must be a positive number (clamped to 1-60)");
      return 2;
    }
    minutes = clampDemoShareMinutes(parsed);
  }

  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const userOnStop = opts.managerOptions?.onStop;
  const manager = new DemoShareManager({
    ...opts.managerOptions,
    onStop: (reason) => {
      userOnStop?.(reason);
      resolveDone();
    },
  });

  let status: DemoShareStatusResponse;
  try {
    status = manager.start({ port, minutes });
  } catch (e) {
    err(`could not start guest demo share: ${(e as Error).message}`);
    return 1;
  }

  if (!status.url || !status.expiresAt) {
    manager.stop();
    err("could not start guest demo share");
    return 1;
  }

  let qr: string;
  try {
    qr = renderQrTerminal(status.url);
  } catch (e) {
    manager.stop();
    err(`could not render QR: ${(e as Error).message}`);
    return 1;
  }

  const endTime = new Date(status.expiresAt);
  const hh = String(endTime.getHours()).padStart(2, "0");
  const mm = String(endTime.getMinutes()).padStart(2, "0");

  out(status.url);
  out("Isolated guest demo — no live bots, inbox, lexicon, or tokens (no Tailscale required on same Wi-Fi)");
  out(`Auto-stops in ${minutes} min (at ${hh}:${mm}) — press Ctrl+C to stop now`);
  out("");
  out(qr);

  opts.onStarted?.(manager, status);
  await done;
  out("Guest demo share stopped.");
  return 0;
}

// ---------------------------------------------------------------------------
// start / mcp
// ---------------------------------------------------------------------------

function openBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["cmd", "/c", "start", "", url] : ["xdg-open", url];
  try {
    Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore" });
  } catch {
    console.warn(`[start] could not open a browser; visit ${url}`);
  }
}

export function buildStartOptions(
  flags: Record<string, string | true>,
): { ok: true; opts: { host?: string; port?: number; demoMode?: boolean; botAvatars?: BotAvatars } } | { ok: false; error: string } {
  const opts: { host?: string; port?: number; demoMode?: boolean; botAvatars?: BotAvatars } = {};
  if (typeof flags.host === "string") opts.host = flags.host;
  if (flags.port !== undefined) {
    const port = Number(flags.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      return { ok: false, error: "--port must be an integer 0-65535" };
    }
    opts.port = port;
  }
  if (flags.demo === true) {
    opts.demoMode = true;
    // Isolate --demo from local ~/.orca/bots custom avatars/emojis just like scripts/demo.ts and demo-share.ts.
    opts.botAvatars = new BotAvatars({ botsDir: "", assetsDir: "" });
  }
  return { ok: true, opts };
}

async function runStart(flags: Record<string, string | true>): Promise<number> {
  const parsed = buildStartOptions(flags);
  if (!parsed.ok) {
    console.error(parsed.error);
    return 2;
  }
  const { runServerMain } = await import("./server/index");
  const { server } = runServerMain(parsed.opts);
  if (flags.open === true) openBrowser(`http://${server.hostname === "0.0.0.0" ? "127.0.0.1" : server.hostname}:${server.port}/`);
  return -1; // keep running
}

export async function main(argv: string[], out: Out = (l) => console.log(l)): Promise<number> {
  const { command, flags, rest } = parseArgs(argv);
  switch (command) {
    case "start":
      return runStart(flags);
    case "mcp": {
      // The bridge runs until stdin closes; config.env can carry SWIPEDUCK_URL / SWIPEDUCK_AGENT_NAME.
      startupConfig();
      const { runStdioMcp } = await import("./mcp/stdio");
      runStdioMcp();
      return -1;
    }
    case "doctor": {
      // Never inspect state or use partially applied file settings after a failed validation.
      const env = { ...process.env };
      try {
        startupConfig(env);
      } catch (e) {
        return runDoctor(out, { startupError: (e as Error).message });
      }
      return runDoctor(out, { env });
    }
    case "token":
      return runToken(flags, out, process.env, undefined, rest);
    case "qr":
      startupConfig();
      return runQr(flags, out);
    case "demo-share":
      startupConfig();
      return runDemoShare(flags, out);
    case "service":
      // Status needs only host/port from a safe config. Uninstall needs no application data.
      if (rest[0] === "status") loadConfigEnv();
      else if (rest[0] !== "uninstall") startupConfig();
      return runService(rest[0], flags, { out, root: ROOT });
    case "hook":
      return runHook(argv.slice(1), { out, root: ROOT });
    case "chat-repair": {
      startupConfig();
      const { runChatRepair } = await import("./cli/chat-repair");
      return runChatRepair(rest, flags, { out });
    }
    case "help":
    case "--help":
    case "-h":
      out(USAGE);
      return 0;
    case "version":
    case "--version":
    case "-v":
      out(VERSION);
      return 0;
    default:
      out(`unknown command: ${command}\n\n${USAGE}`);
      return 2;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then((code) => {
    if (code >= 0) process.exit(code);
  }).catch((e: unknown) => {
    const message = e instanceof Error ? e.message : "unexpected error";
    console.error("swipeduck: " + message.replace(/[\r\n]+/g, " "));
    process.exit(1);
  });
}
