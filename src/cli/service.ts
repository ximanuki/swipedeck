// macOS LaunchAgent service manager (`swipeduck service <install|uninstall|restart|status>`).
// Never embeds secrets from config.env or inbox-token into the plist; the server reads
// <data dir>/config.env and <data dir>/inbox-token itself at startup.

import { envValue } from "../server/brand-env";
import { chmodSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { resolveDataDir } from "../server/security";

export const LEGACY_SERVICE_LABEL = "com.ximanuki.swipedeck";
export const DEFAULT_SERVICE_LABEL = "com.ximanuki.swipeduck";
export const ORCA_APP_BIN_DIR = "/Applications/Orca.app/Contents/Resources/bin";

const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface ServiceRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ServiceFs {
  existsSync(path: string): boolean;
  mkdirSync(path: string, opts?: { recursive?: boolean; mode?: number }): void;
  writeFileSync(path: string, data: string, opts?: { mode?: number }): void;
  chmodSync(path: string, mode: number): void;
  rmSync(path: string, opts?: { force?: boolean }): void;
  statSync(path: string): { size: number; mtimeMs: number };
}

export interface ServiceDeps {
  platform?: NodeJS.Platform;
  home?: string;
  uid?: number;
  root?: string;
  bunPath?: string;
  env?: NodeJS.ProcessEnv;
  out?: (line: string) => void;
  err?: (line: string) => void;
  exec?: (argv: string[]) => Promise<ServiceRunResult>;
  fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  fs?: ServiceFs;
  timeoutMs?: number;
}

export interface ServicePaths {
  label: string;
  domain: string;
  target: string;
  launchAgentsDir: string;
  plistPath: string;
  logsDir: string;
  stdoutPath: string;
  stderrPath: string;
  workingDirectory: string;
  cliEntry: string;
  bunPath: string;
  dataDir?: string;
}

export const SERVICE_USAGE = `Usage:
  swipeduck service install [--label <label>] [--dry-run]
  swipeduck service uninstall [--label <label>]
  swipeduck service restart [--label <label>]
  swipeduck service status [--label <label>]`;

export function validateServiceLabel(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_SERVICE_LABEL;
  if (typeof raw !== "string") throw new Error("--label must be a string");
  const label = raw.trim();
  if (!LABEL_RE.test(label) || label.includes("..")) {
    throw new Error(`invalid --label "${label}" (allowed: letters, digits, ., _, -; no ..)`);
  }
  return label;
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Builds a clean PATH for LaunchAgent (Orca CLI + current Bun dir + standard macOS tool dirs). */
export function buildServicePath(bunPath: string): string {
  const dirs = [
    ORCA_APP_BIN_DIR,
    dirname(bunPath),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ].filter(Boolean);
  return [...new Set(dirs)].join(":");
}

// launchctl and plist identity do not depend on a usable data directory.
function serviceTarget(label: string, home: string, uid: number) {
  const domain = `gui/${uid}`;
  const launchAgentsDir = join(home, "Library", "LaunchAgents");
  return { label, domain, target: `${domain}/${label}`, launchAgentsDir, plistPath: join(launchAgentsDir, `${label}.plist`) };
}

export function resolveServicePaths(opts: {
  label: string;
  home: string;
  uid: number;
  root: string;
  bunPath: string;
  env: NodeJS.ProcessEnv;
}): ServicePaths {
  const dataDir = resolveDataDir(opts.env, opts.home);
  const logsDir = join(dataDir, "logs");
  const logName = opts.label === LEGACY_SERVICE_LABEL ? "swipedeck" : "swipeduck";
  return {
    ...serviceTarget(opts.label, opts.home, opts.uid),
    dataDir: envValue("DATA_DIR", opts.env) !== undefined ? dataDir : undefined,
    logsDir,
    stdoutPath: join(logsDir, logName + ".out.log"),
    stderrPath: join(logsDir, logName + ".err.log"),
    workingDirectory: resolve(opts.root),
    cliEntry: join(resolve(opts.root), "src", "cli.ts"),
    bunPath: opts.bunPath,
  };
}

/**
 * Generates the macOS LaunchAgent plist XML.
 * Deliberately contains only non-secret runtime paths (home, search path and explicit data root) — never tokens or config.env values.
 */
export function buildLaunchAgentPlist(paths: ServicePaths, home: string): string {
  const envPath = buildServicePath(paths.bunPath);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${xmlEscape(paths.label)}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    `    <string>${xmlEscape(paths.bunPath)}</string>`,
    `    <string>${xmlEscape(paths.cliEntry)}</string>`,
    "    <string>start</string>",
    "  </array>",
    "  <key>WorkingDirectory</key>",
    `  <string>${xmlEscape(paths.workingDirectory)}</string>`,
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <true/>",
    "  <key>ThrottleInterval</key>",
    "  <integer>5</integer>",
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    "    <key>HOME</key>",
    `    <string>${xmlEscape(home)}</string>`,
    ...(paths.dataDir ? ["    <key>SWIPEDUCK_DATA_DIR</key>", "    <string>" + xmlEscape(paths.dataDir) + "</string>"] : []),
    "    <key>PATH</key>",
    `    <string>${xmlEscape(envPath)}</string>`,
    "  </dict>",
    "  <key>StandardOutPath</key>",
    `  <string>${xmlEscape(paths.stdoutPath)}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${xmlEscape(paths.stderrPath)}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

function defaultExec(argv: string[]): Promise<ServiceRunResult> {
  return (async () => {
    const proc = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  })();
}

const DEFAULT_FS: ServiceFs = {
  existsSync,
  mkdirSync: (p, o) => {
    mkdirSync(p, o);
  },
  writeFileSync: (p, d, o) => {
    writeFileSync(p, d, o);
  },
  chmodSync,
  rmSync: (p, o) => {
    rmSync(p, o);
  },
  statSync: (p) => {
    const s = statSync(p);
    return { size: s.size, mtimeMs: s.mtimeMs };
  },
};

function resolveHealthBaseUrl(env: NodeJS.ProcessEnv): string {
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

export function nonDarwinGuidance(platform: string): string {
  return [
    `swipeduck service manages macOS LaunchAgents and is not supported on "${platform}".`,
    "Alternatives for running SwipeDuck as a background service:",
    "  - Linux (systemd user service): create ~/.config/systemd/user/swipeduck.service",
    "    with ExecStart=bun /path/to/swipeduck/src/cli.ts start and enable via `systemctl --user enable --now swipeduck`.",
    "  - Docker / container: run `bun src/cli.ts start` with restart policy `unless-stopped`.",
    "  - Foreground: run `swipeduck start` directly.",
  ].join("\n");
}

export async function runService(
  action: string | undefined,
  flags: Record<string, string | true>,
  deps: ServiceDeps = {},
): Promise<number> {
  const platform = deps.platform ?? process.platform;
  const out = deps.out ?? ((l: string) => console.log(l));
  const err = deps.err ?? ((l: string) => process.stderr.write(`${l}\n`));

  if (!action || action === "help" || action === "--help" || action === "-h") {
    out(SERVICE_USAGE);
    return 0;
  }

  if (!["install", "uninstall", "restart", "status"].includes(action)) {
    err(`unknown service subcommand: ${action}`);
    out(SERVICE_USAGE);
    return 2;
  }

  if (platform !== "darwin") {
    err(nonDarwinGuidance(platform));
    return 1;
  }

  let label: string;
  try {
    if (flags.label === true) throw new Error("--label requires a value");
    label = validateServiceLabel(flags.label);
  } catch (e) {
    err((e as Error).message);
    return 2;
  }

  const home = deps.home ?? homedir();
  const uid = deps.uid ?? (typeof process.getuid === "function" ? process.getuid() : 501);
  const root = deps.root ?? resolve(import.meta.dir, "../..");
  const bunPath = deps.bunPath ?? process.execPath;
  const env = deps.env ?? process.env;
  const fs = deps.fs ?? DEFAULT_FS;
  const exec = deps.exec ?? defaultExec;
  const doFetch = deps.fetch ?? fetch;
  let agent = serviceTarget(label, home, uid);
  let printed: ServiceRunResult | undefined;
  // A dry run stays entirely offline. Never rewrite an existing agent or infer a
  // target when launchd and the files on disk disagree.
  if (flags.label === undefined || action === "install") {
    const registered = [];
    for (const name of [DEFAULT_SERVICE_LABEL, LEGACY_SERVICE_LABEL]) {
      const candidate = serviceTarget(name, home, uid);
      const present = fs.existsSync(candidate.plistPath);
      const print = action === "install" && flags["dry-run"] === true
        ? undefined : await exec(["launchctl", "print", candidate.target]);
      if (print && print.code !== 0 && ![3, 113].includes(print.code) && !/could not find service|no such process/i.test(print.stderr)) {
        err("Cannot determine launchctl status for " + name);
        return 1;
      }
      if (print && (print.code === 0) !== present) {
        err("LaunchAgent plist and loaded state disagree for " + name);
        return 1;
      }
      if (present) registered.push({ candidate, print });
    }
    if (registered.length > 1 || (action === "install" && (registered.length || fs.existsSync(agent.plistPath)))) {
      err("LaunchAgent already installed or ambiguous. Check both labels before installing.");
      return 1;
    }
    if (registered[0]) {
      agent = registered[0].candidate;
      printed = registered[0].print;
    }
  }

  const pathsForTarget = () => resolveServicePaths({ label: agent.label, home, uid, root, bunPath, env });
  if (action === "install") {
    const paths = pathsForTarget();
    const plist = buildLaunchAgentPlist(paths, home);
    const dryRun = flags["dry-run"] === true;
    if (dryRun) {
      out(`[dry-run] label:      ${paths.label}`);
      out(`[dry-run] plist:      ${paths.plistPath}`);
      out(`[dry-run] logs dir:   ${paths.logsDir}`);
      out(`[dry-run] stdout log: ${paths.stdoutPath}`);
      out(`[dry-run] stderr log: ${paths.stderrPath}`);
      out("");
      out(plist.trimEnd());
      return 0;
    }

    fs.mkdirSync(paths.logsDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(paths.logsDir, 0o700);
    fs.mkdirSync(paths.launchAgentsDir, { recursive: true });
    fs.writeFileSync(paths.plistPath, plist, { mode: 0o600 });
    fs.chmodSync(paths.plistPath, 0o600);

    const lint = await exec(["plutil", "-lint", paths.plistPath]);
    if (lint.code !== 0) {
      err(`plutil -lint failed: ${(lint.stderr || lint.stdout).trim()}`);
      return 1;
    }

    // Bootout ignores missing service cleanly when installing for the first time.
    await exec(["launchctl", "bootout", paths.target]);
    const boot = await exec(["launchctl", "bootstrap", paths.domain, paths.plistPath]);
    if (boot.code !== 0) {
      err(`launchctl bootstrap failed: ${(boot.stderr || boot.stdout).trim()}`);
      return 1;
    }

    out(`installed LaunchAgent: ${paths.label}`);
    out(`plist:  ${paths.plistPath}`);
    out(`stdout: ${paths.stdoutPath}`);
    out(`stderr: ${paths.stderrPath}`);
    return 0;
  }

  if (action === "uninstall") {
    await exec(["launchctl", "bootout", agent.target]);
    const existed = fs.existsSync(agent.plistPath);
    if (existed) fs.rmSync(agent.plistPath, { force: true });
    out(`uninstalled LaunchAgent: ${agent.label}${existed ? ` (removed ${agent.plistPath})` : " (plist not present)"}`);
    return 0;
  }

  if (action === "restart") {
    const res = await exec(["launchctl", "kickstart", "-k", agent.target]);
    if (res.code !== 0) {
      err(`launchctl kickstart failed: ${(res.stderr || res.stdout).trim()}`);
      err("hint: run `swipeduck service install` if the service is not loaded yet");
      return 1;
    }
    out(`restarted LaunchAgent: ${agent.label}`);
    return 0;
  }

  // status
  const plistExists = fs.existsSync(agent.plistPath);
  const print = printed ?? await exec(["launchctl", "print", agent.target]);
  const loaded = print.code === 0;
  const pidMatch = /\bpid\s*=\s*(\d+)/i.exec(print.stdout);
  const stateMatch = /\bstate\s*=\s*([a-zA-Z0-9_-]+)/i.exec(print.stdout);

  const base = resolveHealthBaseUrl(env);
  let healthy = false;
  let healthSummary = "unreachable";
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), deps.timeoutMs ?? 1500);
    const res = await doFetch(`${base}/api/health`, { signal: ctl.signal, headers: { accept: "application/json" } });
    clearTimeout(timer);
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; version?: string; inboxPending?: number };
    if (res.ok && data.ok) {
      healthy = true;
      healthSummary = `up (version ${data.version ?? "?"}, ${data.inboxPending ?? 0} pending)`;
    } else {
      healthSummary = `HTTP ${res.status}`;
    }
  } catch {
    healthSummary = "unreachable";
  }

  out(`LaunchAgent: ${agent.label}`);
  out(`plist:       ${agent.plistPath} (${plistExists ? "present" : "missing"})`);
  out(
    `launchctl:   ${loaded ? "loaded" : "not loaded"}${stateMatch ? ` (state=${stateMatch[1]})` : ""}${pidMatch ? ` (pid=${pidMatch[1]})` : ""}`,
  );
  out(`health:      ${base}/api/health -> ${healthSummary}`);
  try {
    const paths = pathsForTarget();
    out(`stdout log:  ${paths.stdoutPath} (${fs.existsSync(paths.stdoutPath) ? "exists" : "not created yet"})`);
    out(`stderr log:  ${paths.stderrPath} (${fs.existsSync(paths.stderrPath) ? "exists" : "not created yet"})`);
  } catch (e) {
    out(`logs:        unavailable (${(e as Error).message})`);
  }
  return loaded && healthy ? 0 : 1;
}
