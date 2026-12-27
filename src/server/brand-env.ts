// Input inventory, including the two build-time options. SYNC_REASON is child output only.
export const ENV_SUFFIXES = [
  "ACTION_ALLOWED_REPOS", "ACTION_PRESETS_PATH", "AGENT_NAME", "AGENT_TOKENS_PATH",
  "ALLOWED_HOSTS", "ALLOW_LEGACY_TOKEN", "ANDROID_UPDATE_DIR", "CHROME",
  "CLARIFY_CAPTURE_ENABLED", "CLARIFY_CAPTURE_PATH", "CONFIG_ENV", "DATA_DIR",
  "DEFAULT_URL", "DEMO", "DISABLE_LEGACY_TOKEN", "HISTORY_MEDIA_KEEP",
  "HISTORY_MEDIA_KEEP_GLOBAL", "HOST", "INBOX_STORE", "INBOX_TOKEN", "INBOX_TOKEN_FILE", "INCIDENTS_PATH",
  "LEXICON_PATH", "LEXICON_SYNC_ARGS", "LEXICON_SYNC_BIN", "LEXICON_SYNC_DEBOUNCE_MS",
  "LEXICON_SYNC_TIMEOUT_MS", "LIVE", "MCP_MAX_WAIT_SECONDS", "MEDIA_ROOTS", "METRICS_PATH",
  "NOTIFY_SETTINGS_PATH", "ORCA_ASSETS_DIR", "ORCA_BIN", "ORCA_BOTS_DIR", "ORCA_FROM",
  "PORT", "PROVIDERS", "PUBLIC_URL", "QUESTION_GATE", "QUESTION_GATE_STORE", "RAIL_PREFS_PATH",
  "SENT_TTL_MS", "URL", "WEB_PUSH_SUBJECT", "WIKI_CLI_NAME", "WIKI_WAKARAN_HINT",
] as const;

export type EnvSuffix = typeof ENV_SUFFIXES[number];
type Value = string | number | boolean;
type Snapshot = Readonly<Record<string, Value | undefined>>;
type Pairs = readonly (readonly [string, string])[];
const auth = new Set(["INBOX_TOKEN", "INBOX_TOKEN_FILE", "AGENT_TOKENS_PATH", "ALLOW_LEGACY_TOKEN", "DISABLE_LEGACY_TOKEN"]);

/** Resolve before parsing. Keep the first occurrence of each spelling in config.env. */
export function resolveEnv(suffix: string, cli?: Value, processSnapshot: Snapshot = process.env, filePairs: Pairs = []) {
  if (cli !== undefined) return { value: cli, source: "cli", key: suffix };
  const primary = "SWIPEDUCK_" + suffix;
  const legacy = "SWIPEDECK_" + suffix;
  for (const source of ["process", "file"] as const) {
    const read = (key: string) => source === "process" ? processSnapshot[key] : filePairs.find(([k]) => k === key)?.[1];
    const a = read(primary);
    const b = read(legacy);
    if (auth.has(suffix) && a !== undefined && b !== undefined && a !== b) {
      throw new Error(`Conflicting ${source} keys: ${primary}, ${legacy}`);
    }
    if (a !== undefined) return { value: a, source, key: primary };
    if (b !== undefined) return { value: b, source, key: legacy };
  }
  return { value: undefined, source: "default", key: undefined };
}

export function envValue(suffix: EnvSuffix, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return resolveEnv(suffix, undefined, env).value as string | undefined;
}

export function orcaSubjectBrand(sender = envValue("ORCA_FROM")) {
  return sender?.trim().toLowerCase() === "swipedeck" ? "SWIPEDECK" : "SWIPEDUCK";
}
