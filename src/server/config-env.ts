// `<data dir>/config.env`: persistent settings for `swipeduck start` / `swipeduck mcp` without
// editing shell profiles. Plain `KEY=VALUE` lines:
//
//   # comment
//   SWIPEDUCK_PORT=4177
//   export SWIPEDUCK_ALLOWED_HOSTS="deck.example.com"
//   SWIPEDUCK_PUBLIC_URL="https://my-mac.tail-example.ts.net:7443"
//   SWIPEDUCK_AGENT_NAME='Claude Code'   # inline comments after unquoted values
//
// Rules: only SWIPEDUCK_* and SWIPEDECK_* keys are applied (the file can never change PATH, HOME, …); a key already set
// in the environment wins; the file must be a regular file (no symlink) of at most 64 KiB. Values are
// never logged or printed — only key names are reported.
//   SWIPEDUCK_CONFIG_ENV  another file (absolute; same state-path rules as the inbox store)

import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { envValue, resolveEnv } from "./brand-env";
import { checkParents, pinDataDir } from "./data-dir";
import { checkStatePath, resolveDataDir, checkInboxTokenValue } from "./security";

export const CONFIG_ENV_MAX_BYTES = 64 * 1024;
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SETTING = /^SWIPE(?:DUCK|DECK)_(.+)$/;

export interface ConfigEnvResult {
  path: string;
  /** True when the file existed and was read. */
  loaded: boolean;
  /** Keys set from the file (names only). */
  applied: string[];
  /** Keys present in the file but not applied (already set, or outside both brand prefixes). */
  skipped: string[];
  /** Why the file was not read (never contains a value). */
  error?: string;
}

/** config.env path: SWIPEDUCK_CONFIG_ENV (validated) or <data dir>/config.env. */
export function resolveConfigEnvPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = envValue("CONFIG_ENV", env)?.trim();
  return checkStatePath(explicit ?? join(resolveDataDir(env), "config.env"), "config.env");
}

function unescapeDouble(s: string): string {
  return s.replace(/\\([\\"nrt$])/g, (_, c: string) => ({ n: "\n", r: "\r", t: "\t" })[c] ?? c);
}

/** Parses config.env text into ordered [key, value] pairs. Malformed lines are skipped. */
export function parseConfigEnv(text: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice(7).trimStart();
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!KEY_RE.test(key)) continue;
    let rest = line.slice(eq + 1).trim();
    let value: string;
    if (rest.startsWith('"')) {
      const m = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(rest);
      if (!m) continue;
      value = unescapeDouble(m[1]!);
    } else if (rest.startsWith("'")) {
      const m = /^'([^']*)'\s*(?:#.*)?$/.exec(rest);
      if (!m) continue;
      value = m[1]!;
    } else {
      const hash = rest.search(/\s#/);
      if (hash >= 0) rest = rest.slice(0, hash);
      value = rest.trim();
    }
    out.push([key, value]);
  }
  return out;
}

/**
 * Applies `<data dir>/config.env` to `env` (default process.env): one setting per suffix, preserving process overrides.
 * Missing file -> { loaded: false }. Never throws for a bad file (reported in `error`); never logs values.
 */
export function loadConfigEnv(envPath?: string, env: NodeJS.ProcessEnv = process.env): ConfigEnvResult {
  let path: string;
  try {
    path = envPath ? checkStatePath(envPath, "config.env") : resolveConfigEnvPath(env);
  } catch (e) {
    return { path: envPath ?? "", loaded: false, applied: [], skipped: [], error: (e as Error).message };
  }
  const result: ConfigEnvResult = { path, loaded: false, applied: [], skipped: [] };
  try {
    checkParents(dirname(path));
    const st = lstatSync(path);
    if (st.isSymbolicLink() || !st.isFile()) return { ...result, error: "config.env must be a regular file (not a symlink)" };
    if ((process.getuid && st.uid !== process.getuid()) || st.nlink !== 1 || (st.mode & 0o022)) {
      return { ...result, error: "config.env has unsafe ownership or permissions" };
    }
    if (st.size > CONFIG_ENV_MAX_BYTES) return { ...result, error: `config.env is larger than ${CONFIG_ENV_MAX_BYTES} bytes` };
    const pairs = parseConfigEnv(readFileSync(path, "utf8"));
    // Stage first, so a conflicting credential never leaves a half-applied file.
    const pending = new Map<string, string>();
    for (const [key, value] of pairs) {
      const suffix = SETTING.exec(key)?.[1];
      if (suffix && suffix !== "DATA_DIR" && suffix !== "CONFIG_ENV" && !pending.has(key)) {
        const chosen = resolveEnv(suffix, undefined, env, pairs);
        if (chosen.source === "file" && chosen.key === key) {
          pending.set(key, value);
          continue;
        }
      }
      if (!result.skipped.includes(key)) result.skipped.push(key);
    }
    for (const [key, value] of pending) env[key] = value;
    return { ...result, loaded: true, applied: [...pending.keys()] };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return result;
    return { ...result, error: code ? "config.env could not be read (" + code + ")" : (e as Error).message };
  }
}

/** Run before opening a socket, creating state or launching a helper. */
export function startupConfig(env = process.env) {
  const root = pinDataDir(env);
  const result = loadConfigEnv(undefined, env);
  if (result.error) throw new Error(result.error);
  const on = (v?: string) => /^(1|true)$/i.test(v?.trim() ?? "");
  const allow = envValue("ALLOW_LEGACY_TOKEN", env);
  const disable = envValue("DISABLE_LEGACY_TOKEN", env);
  if (on(allow) && on(disable)) throw new Error("Conflicting ALLOW_LEGACY_TOKEN and DISABLE_LEGACY_TOKEN settings");
  for (const flag of [allow, disable]) {
    if (flag !== undefined && !/^(1|0|true|false)$/i.test(flag.trim())) throw new Error("Invalid legacy token setting");
  }
  const token = envValue("INBOX_TOKEN", env);
  if (token !== undefined && checkInboxTokenValue(token.trim())) throw new Error("Invalid INBOX_TOKEN setting");
  // Check default credential paths too, before an inbox token can be minted.
  const defaults = { INBOX_TOKEN_FILE: "inbox-token", AGENT_TOKENS_PATH: "agent-tokens.json" };
  for (const suffix of ["INBOX_TOKEN_FILE", "AGENT_TOKENS_PATH", "INBOX_STORE", "LEXICON_PATH", "ACTION_PRESETS_PATH",
    "QUESTION_GATE_STORE", "RAIL_PREFS_PATH", "NOTIFY_SETTINGS_PATH", "METRICS_PATH", "CLARIFY_CAPTURE_PATH"] as const) {
    const configured = envValue(suffix, env);
    const value = configured ?? (suffix === "INBOX_TOKEN_FILE" || suffix === "AGENT_TOKENS_PATH" ? join(root, defaults[suffix]) : undefined);
    if (value === undefined) continue;
    const path = checkStatePath(value.trim(), suffix);
    // Lexicons and presets can live in a checkout or a linked folder. Keep
    // checkStatePath and leaf checks, but reserve strict ancestry for private state.
    if (suffix !== "LEXICON_PATH" && suffix !== "ACTION_PRESETS_PATH") checkParents(dirname(path));
    try {
      const st = lstatSync(path);
      if (!st.isFile()) throw new Error("expected a regular file (not a symlink)");
      if (st.nlink !== 1) throw new Error("unexpected hard link");
      if (process.getuid && st.uid !== process.getuid()) throw new Error("unexpected owner");
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") throw new Error(`Unsafe ${suffix}: ${code ?? (e as Error).message}`);
    }
    if (configured !== undefined && path !== value) env[resolveEnv(suffix, undefined, env).key!] = path;
  }
  return result;
}
