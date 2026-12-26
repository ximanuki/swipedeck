// Single source of truth for bot-name validation (Orca CLI argv, dispatch, /api/bot-avatar/:name).

/**
 * Unicode letters / digits (Japanese bot names like 「経理くん」) plus space _ . -; the first char is
 * a letter or digit, so "-flag", "/", "\\", quotes, angle brackets, NUL and shell metacharacters can
 * never pass, and ".." (path traversal) is refused explicitly.
 */
export const BOT_NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,63}$/u;

/**
 * Longest `agentIdentityKey` of a valid name, in UTF-16 units: 64 characters, each of which NFKC can
 * expand to at most 18. Only a sanity cap for keys read back from disk.
 */
export const AGENT_IDENTITY_KEY_MAX = 64 * 18 * 2;

/**
 * The one answer to "is this the same agent?". Compatibility forms (full width, half-width kana, the
 * Kelvin sign), decomposed marks, case and spacing all fold to one key. Everything that decides who may
 * read or act for whom compares this key, so two routes can never disagree about an agent. Look-alike
 * letters of other scripts are not folded: they stay different agents.
 */
export function agentIdentityKey(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase().normalize("NFKC");
}

export function isValidBotName(name: unknown): name is string {
  return typeof name === "string" && BOT_NAME_RE.test(name) && !name.includes("..");
}
