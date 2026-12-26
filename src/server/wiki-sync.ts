import { spawn, type ChildProcess } from "node:child_process";
import { envValue } from "./brand-env";
import { isAbsolute } from "node:path";
import type { Readable } from "node:stream";
import { REDACTION_INPUT_LIMIT, redactSecrets } from "./wiki";

function milliseconds(raw: string | undefined, fallback: number, min: number, max: number) {
  const value = raw?.trim();
  return value && /^[-+]?\d+$/.test(value) ? Math.max(min, Math.min(max, Number(value))) : fallback;
}

export function loadLexiconSyncConfig(env: NodeJS.ProcessEnv) {
  const bin = envValue("LEXICON_SYNC_BIN", env) ?? "";
  const argsText = envValue("LEXICON_SYNC_ARGS", env)?.trim();
  const config = {
    enabled: false, bin, args: [] as string[], configError: null as string | null,
    debounceMs: milliseconds(envValue("LEXICON_SYNC_DEBOUNCE_MS", env), 1500, 0, 60000),
    timeoutMs: milliseconds(envValue("LEXICON_SYNC_TIMEOUT_MS", env), 30000, 1000, 120000),
  };
  if (!bin.trim()) return config;
  if (!isAbsolute(bin) || bin.includes("\0")) {
    config.configError = "SWIPEDUCK_LEXICON_SYNC_BIN must be an absolute path without NUL";
    return config;
  }
  try {
    const args: unknown = argsText ? JSON.parse(argsText) : [];
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string" && !arg.includes("\0"))) throw new Error();
    config.args = args;
    config.enabled = true;
  } catch {
    config.configError = "SWIPEDUCK_LEXICON_SYNC_ARGS must be a JSON array of strings without NUL";
  }
  return config;
}

interface SyncStatus {
  enabled: boolean;
  status: "disabled" | "idle" | "running" | "ok" | "error" | "conflict";
  inFlight: boolean;
  pendingRerun: boolean;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastExitCode: number | null;
  lastReason: string | null;
  lastError: string | null;
  runCount: number;
  errorCount: number;
  conflictCount: number;
  configError: string | null;
}

function hasConflicts(stdout: string): boolean {
  try {
    const conflicts = JSON.parse(stdout)?.conflicts;
    return Array.isArray(conflicts) && conflicts.length > 0;
  } catch {
    return false; // Sync programs may also emit plain text.
  }
}

function syncEnv(path: string, reason: string) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^SWIPE(?:DECK|DUCK)_(INBOX_TOKEN|SESSION_SECRET|AUTH_TOKEN)/i.test(key)) delete env[key];
  }
  env.SWIPEDUCK_LEXICON_PATH = env.SWIPEDECK_LEXICON_PATH = path;
  env.SWIPEDUCK_SYNC_REASON = env.SWIPEDECK_SYNC_REASON = reason;
  return env;
}

function collect(stream: Readable, overflow: () => void) {
  const buffer = Buffer.alloc(256 * 1024);
  let size = 0;
  stream.on("data", (chunk: Buffer) => {
    const copied = chunk.copy(buffer, size);
    size += copied;
    if (copied < chunk.length) overflow();
  });
  return () => buffer.toString("utf8", 0, size);
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals | 0): boolean {
  if (process.platform === "win32" || !child.pid) return false;
  try {
    return process.kill(-child.pid, signal);
  } catch {
    return false; // The group may already have exited.
  }
}

function spawnSyncProgram(
  config: ReturnType<typeof loadLexiconSyncConfig>, path: string, reason: string,
  finish: (code: number | null, failure: string | null, stdout: string, stderr: string) => void,
) {
  const args = config.args.map((arg) => arg === "{{LEXICON_PATH}}" ? path : arg);
  const child = spawn(config.bin, args, {
    shell: false, detached: process.platform !== "win32", windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"], env: syncEnv(path, reason),
  });
  let failure: string | null = null;
  let killTimer: NodeJS.Timeout | undefined;
  let closed = false;
  const signal = (sig: "SIGTERM" | "SIGKILL") => {
    if (!signalGroup(child, sig) && !closed) child.kill(sig);
  };
  const terminate = (cause: string, graceMs: number) => {
    if (failure) return;
    clearTimeout(timeout);
    failure = cause;
    signal("SIGTERM");
    killTimer = setTimeout(() => {
      signal("SIGKILL");
      killTimer = undefined;
      if (closed) finish(null, failure, stdout(), stderr());
    }, graceMs);
    killTimer.unref();
  };
  const timeout = setTimeout(() => terminate("timeout", 1000), config.timeoutMs);
  timeout.unref();
  const overflow = () => terminate("output limit exceeded", 1000);
  const stdout = collect(child.stdout, overflow);
  const stderr = collect(child.stderr, overflow);
  child.once("error", (err: NodeJS.ErrnoException) => {
    failure ??= err.code ?? "spawn";
  });
  child.once("close", (code, sig) => {
    closed = true;
    clearTimeout(timeout);
    // A descendant can ignore TERM and close both pipes before the wrapper exits.
    // Keep shutdown and flush pending until the group is killed.
    if (killTimer && signalGroup(child, 0)) {
      killTimer.ref();
      return;
    }
    clearTimeout(killTimer);
    finish(failure ? null : code, failure ?? sig, stdout(), stderr());
  });
  return () => terminate("disposed", 500);
}

export class LexiconSyncScheduler {
  private readonly state: SyncStatus;
  private timer?: NodeJS.Timeout;
  private cancel?: () => void;
  private pendingReason = "";
  private disposed = false;
  private waiters: Array<() => void> = [];

  constructor(
    private readonly config: ReturnType<typeof loadLexiconSyncConfig>,
    private readonly lexiconPath: string | null,
    private readonly warn: (message: string) => void = console.warn,
  ) {
    const enabled = !!lexiconPath && config.enabled;
    this.state = {
      enabled, status: enabled ? "idle" : "disabled", inFlight: false, pendingRerun: false,
      lastRunAt: null, lastSuccessAt: null, lastExitCode: null, lastReason: null, lastError: null,
      runCount: 0, errorCount: 0, conflictCount: 0, configError: config.configError,
    };
  }

  getStatus(): Readonly<SyncStatus> {
    return Object.freeze({ ...this.state });
  }

  schedule(reason: string): void {
    if (this.disposed || !this.state.enabled) return;
    if (this.state.inFlight) {
      this.pendingReason = reason;
      this.state.pendingRerun = true;
      return;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.run(reason);
    }, this.config.debounceMs);
    this.timer.unref();
    if (this.waiters.length) this.timer.ref();
  }

  private run(reason: string): void {
    const path = this.lexiconPath;
    if (this.disposed || !path) return;
    const s = this.state;
    s.inFlight = true;
    s.status = "running";
    s.lastRunAt = new Date().toISOString();
    s.lastReason = redactSecrets(reason.slice(0, REDACTION_INPUT_LIMIT));
    s.runCount++;
    const finish = (code: number | null, failure: string | null, stdout: string, stderr: string) => {
      try {
        if (this.disposed) return;
        s.lastExitCode = code;
        const conflict = code === 2 || (!failure && hasConflicts(stdout));
        if (code === 0 && !conflict) {
          s.status = "ok";
          s.lastSuccessAt = new Date().toISOString();
          s.lastError = null;
          return;
        }
        s.status = conflict ? "conflict" : "error";
        if (conflict) s.conflictCount++;
        else s.errorCount++;
        // Never echo error messages or argv. Parse conflicts before clipping diagnostics.
        const summary = conflict ? "conflict" : `sync failed (${failure ?? code})`;
        const detail = stderr.slice(0, REDACTION_INPUT_LIMIT).trim() || stdout.slice(0, REDACTION_INPUT_LIMIT).trim();
        s.lastError = redactSecrets(summary + " " + detail).trim().slice(0, 500);
        try {
          this.warn("[lexicon-sync] " + s.lastError);
        } catch {
          // An optional logger must not break the scheduler.
        }
      } finally {
        this.cancel = undefined;
        s.inFlight = false;
        if (s.pendingRerun && !this.disposed) {
          s.pendingRerun = false;
          this.schedule(this.pendingReason);
        }
        this.notifyIdle();
      }
    };
    try {
      this.cancel = spawnSyncProgram(this.config, path, reason, finish);
    } catch (e) {
      finish(null, (e as NodeJS.ErrnoException).code ?? "spawn", "", "");
    }
  }

  private notifyIdle(): void {
    if (!this.timer && !this.state.inFlight) {
      for (const resolve of this.waiters.splice(0)) resolve();
    }
  }

  flush(): Promise<void> {
    if (!this.timer && !this.state.inFlight) return Promise.resolve();
    this.timer?.ref();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.state.enabled = false;
    this.state.status = "disabled";
    this.state.pendingRerun = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.cancel?.();
    this.notifyIdle();
  }
}
