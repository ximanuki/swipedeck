// `~/.swipedeck/config.env`: persistent settings for `swipedeck start` / `swipedeck mcp` without
// editing shell profiles. Plain `KEY=VALUE` lines:
//
//   # comment
//   SWIPEDECK_PORT=4177
//   export SWIPEDECK_ALLOWED_HOSTS="deck.example.com"
//   SWIPEDECK_PUBLIC_URL="https://my-mac.tail-example.ts.net:7443"
//   SWIPEDECK_AGENT_NAME='Claude Code'   # inline comments after unquoted values
//
// Rules: only SWIPEDECK_* keys are applied (the file can never change PATH, HOME, …); a key already set
// in the environment wins; the file must be a regular file (no symlink) of at most 64 KiB. Values are
// never logged or printed — only key names are reported.
//   SWIPEDECK_CONFIG_ENV  another file (absolute; same state-path rules as the inbox store)

import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkStatePath, resolveDataDir } from "./security";

export const CONFIG_ENV_MAX_BYTES = 64 * 1024;
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ALLOWED_PREFIX = "SWIPEDECK_";

export interface ConfigEnvResult {
  path: string;
  /** True when the file existed and was read. */
  loaded: boolean;
  /** Keys set from the file (names only). */
  applied: string[];
  /** Keys present in the file but not applied (already set, or not a SWIPEDECK_* key). */
  skipped: string[];
  /** Why the file was not read (never contains a value). */
  error?: string;
}

/** config.env path: SWIPEDECK_CONFIG_ENV (validated) or <data dir>/config.env. */
export function resolveConfigEnvPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.SWIPEDECK_CONFIG_ENV?.trim();
  return checkStatePath(explicit || join(resolveDataDir(env), "config.env"), "config.env");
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
 * Applies `<data dir>/config.env` to `env` (default process.env): SWIPEDECK_* keys that are not set yet.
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
  if (!existsSync(path)) return result;
  try {
    const st = lstatSync(path);
    if (st.isSymbolicLink() || !st.isFile()) return { ...result, error: "config.env must be a regular file (not a symlink)" };
    if (st.size > CONFIG_ENV_MAX_BYTES) return { ...result, error: `config.env is larger than ${CONFIG_ENV_MAX_BYTES} bytes` };
    const pairs = parseConfigEnv(readFileSync(path, "utf8"));
    result.loaded = true;
    for (const [key, value] of pairs) {
      if (!key.startsWith(ALLOWED_PREFIX) || env[key] !== undefined) {
        if (!result.skipped.includes(key)) result.skipped.push(key);
        continue;
      }
      env[key] = value;
      result.applied.push(key);
    }
    return result;
  } catch (e) {
    return { ...result, loaded: false, error: `config.env could not be read (${(e as NodeJS.ErrnoException).code ?? "error"})` };
  }
}
