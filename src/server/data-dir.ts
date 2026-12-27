import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, sep } from "node:path";
import { envValue } from "./brand-env";

export const DENIED_HOME_DIRS = [".ssh", ".aws", ".claude", ".codex", ".gemini", ".config", ".gnupg", ".kube", ".docker"];
const marker = Buffer.from("SWIPEDUCK-MOVED-v1\n", "ascii");
const knownFiles = new Set([
  "history.json", "web-push-state", "question-gate-events.jsonl", "agent-activity.json",
  "config.env", "inbox-token", "agent-tokens.json", "inbox.json", "lexicon.md", "action-presets.json",
  "question-gate.json", "rail-prefs.json", "notify-settings.json", "metrics-events.jsonl", "clarify-events.jsonl",
]);
const pinned = new WeakMap<NodeJS.ProcessEnv, { home: string; root: string }>();

function stat(path: string) {
  try {
    return lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error("State path is inaccessible");
  }
}

function owned(st: NonNullable<ReturnType<typeof stat>>) {
  return !process.getuid || st.uid === process.getuid();
}

export function validatePath(path: string, what: string, home: string) {
  if (!path || path.includes("\0")) throw new Error(`${what}: empty path or NUL`);
  if (!isAbsolute(path)) throw new Error(`${what}: path must be absolute`);
  if (path.split(/[\\/]/).includes("..")) throw new Error(`${what}: path must not contain ..`);
  const lower = normalize(path).toLowerCase();
  for (const d of DENIED_HOME_DIRS) {
    const dir = join(home, d).toLowerCase();
    if (lower === dir || lower.startsWith(dir + sep)) throw new Error(`${what}: path is inside a credential directory`);
  }
}

// macOS exposes its system temp directories via /tmp and /var.
export function checkParents(dir: string) {
  for (let p = dir; dirname(p) !== p; p = dirname(p)) {
    const st = stat(p);
    if (st?.isSymbolicLink() && !(process.platform === "darwin" && ["/tmp", "/var"].includes(p))) {
      throw new Error("State path contains a symlink");
    }
    if (st && !st.isDirectory() && !st.isSymbolicLink()) throw new Error("Invalid state directory");
    if (basename(p) === ".git" || (st && stat(join(p, ".git")))) throw new Error("State path inside a git work tree");
  }
}

function safeDir(dir: string) {
  checkParents(dir);
  const st = stat(dir);
  if (!st) return false;
  if (!st.isDirectory() || !owned(st) || (st.mode & 0o722) !== 0o700) throw new Error("Unsafe data directory owner or permissions");
  return true;
}

function moved(old: string, next: string) {
  const st = stat(old);
  if (!st || st.isDirectory()) return false;
  if (!st.isFile() || !owned(st) || st.nlink !== 1 || (st.mode & 0o7777) !== 0o400 ||
      st.size !== marker.length || !readFileSync(old).equals(marker) || !safeDir(next)) {
    throw new Error("Invalid migration marker or missing SwipeDuck directory");
  }
  return true;
}

/** Only explicitly known state files can follow a completed, offline migration. */
export function migratedPath(path: string, home = homedir()) {
  const old = join(home, ".swipedeck");
  const next = join(home, ".swipeduck");
  if (dirname(path) === old && knownFiles.has(basename(path)) && moved(old, next)) return join(next, basename(path));
  return path;
}

export function resolveDataDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const startup = pinned.get(env);
  if (startup?.home === home) return startup.root;
  const raw = envValue("DATA_DIR", env);
  const old = join(home, ".swipedeck");
  const next = join(home, ".swipeduck");
  const explicit = raw?.trim();
  if (explicit !== undefined) validatePath(explicit, "DATA_DIR", home);
  const path = explicit === undefined ? undefined : normalize(explicit).replace(/[/\\]+$/, "") || sep;
  if (home === homedir() && Bun.main.startsWith(join(import.meta.dir, "../../tests/")) &&
      (!path || [old, next].some(root => path === root || path.startsWith(root + sep)))) {
    throw new Error("a test must not use the real ~/.swipedeck or ~/.swipeduck: import tests/isolate-data-dir.ts first");
  }
  if (path !== undefined) {
    if (path === old && moved(old, next)) return next;
    safeDir(path);
    return path;
  }
  if (moved(old, next)) return next;
  const legacy = safeDir(old);
  if (safeDir(next) && legacy) throw new Error("Both data directories exist. Back up and select one with SWIPEDUCK_DATA_DIR");
  return legacy ? old : next;
}

/** Pin only a real entry point. Library calls and isolated tests can inject independent homes. */
export function pinDataDir(env = process.env, home = homedir()) {
  const root = resolveDataDir(env, home);
  pinned.set(env, { home, root });
  return root;
}

export function ensureDataDir(env = process.env, home = homedir()) {
  const dir = resolveDataDir(env, home);
  if (safeDir(dir)) return dir;
  mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST" || !safeDir(dir)) throw e;
  }
  return dir;
}
