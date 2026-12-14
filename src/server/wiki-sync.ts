import { execFile, type ChildProcess, type ExecFileException } from "node:child_process";
import { isAbsolute } from "node:path";
import { redactSecrets } from "./wiki";

function milliseconds(raw: string | undefined, fallback: number, min: number, max: number) {
  const value = raw?.trim();
  return value && /^[-+]?\d+$/.test(value) ? Math.max(min, Math.min(max, Number(value))) : fallback;
}

export function loadLexiconSyncConfig(env: NodeJS.ProcessEnv) {
  const bin = env.SWIPEDECK_LEXICON_SYNC_BIN ?? "";
  const argsText = env.SWIPEDECK_LEXICON_SYNC_ARGS?.trim();
  const config = {
    enabled: false, bin, args: [] as string[], configError: null as string | null,
    debounceMs: milliseconds(env.SWIPEDECK_LEXICON_SYNC_DEBOUNCE_MS, 1500, 0, 60000),
    timeoutMs: milliseconds(env.SWIPEDECK_LEXICON_SYNC_TIMEOUT_MS, 30000, 1000, 120000),
  };
  if (!bin.trim()) return config;
  if (!isAbsolute(bin) || bin.includes("\0")) {
    config.configError = "SWIPEDECK_LEXICON_SYNC_BIN must be an absolute path without NUL";
    return config;
  }
  try {
    const args: unknown = argsText ? JSON.parse(argsText) : [];
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string" && !arg.includes("\0"))) throw new Error();
    config.args = args;
    config.enabled = true;
  } catch {
    config.configError = "SWIPEDECK_LEXICON_SYNC_ARGS must be a JSON array of strings without NUL";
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

export class LexiconSyncScheduler {
  private readonly state: SyncStatus;
  private timer?: NodeJS.Timeout;
  private child?: ChildProcess;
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
    s.lastReason = redactSecrets(reason);
    s.runCount++;
    const finish = (err: ExecFileException | null, stdout: string, stderr: string) => {
      try {
        if (this.disposed) return;
        s.lastExitCode = !err ? 0 : typeof err.code === "number" ? err.code : null;
        const conflict = s.lastExitCode === 2 || hasConflicts(stdout);
        if (!err && !conflict) {
          s.status = "ok";
          s.lastSuccessAt = new Date().toISOString();
          s.lastError = null;
          return;
        }
        s.status = conflict ? "conflict" : "error";
        if (conflict) s.conflictCount++;
        else s.errorCount++;
        // execFile errors can include the entire command line. Never echo err.message or argv.
        const timedOut = err?.killed && !err.code;
        const summary = conflict ? "conflict" : timedOut ? "timeout" : `sync failed (${err?.code ?? err?.signal ?? "spawn"})`;
        s.lastError = redactSecrets([summary, stderr.trim() || stdout.trim()].join(" ")).trim().slice(0, 500);
        try {
          this.warn("[lexicon-sync] " + s.lastError);
        } catch {
          // An optional logger must not break the scheduler.
        }
      } finally {
        this.child = undefined;
        s.inFlight = false;
        if (s.pendingRerun && !this.disposed) {
          s.pendingRerun = false;
          this.schedule(this.pendingReason);
        }
        this.notifyIdle();
      }
    };
    try {
      this.child = execFile(this.config.bin, this.config.args.map((a) => a === "{{LEXICON_PATH}}" ? path : a), {
        shell: false, windowsHide: true, timeout: this.config.timeoutMs, killSignal: "SIGKILL", maxBuffer: 256 * 1024,
        env: { ...process.env, SWIPEDECK_LEXICON_PATH: path, SWIPEDECK_SYNC_REASON: reason },
      }, finish);
    } catch (e) {
      finish(e as ExecFileException, "", "");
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
    this.child?.kill();
    this.notifyIdle();
  }
}
