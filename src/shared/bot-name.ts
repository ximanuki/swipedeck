// Single source of truth for bot-name validation (Orca CLI argv, dispatch, /api/bot-avatar/:name).

/**
 * Unicode letters / digits (Japanese bot names like 「経理くん」) plus space _ . -; the first char is
 * a letter or digit, so "-flag", "/", "\\", quotes, angle brackets, NUL and shell metacharacters can
 * never pass, and ".." (path traversal) is refused explicitly.
 */
export const BOT_NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,63}$/u;

export function isValidBotName(name: unknown): name is string {
  return typeof name === "string" && BOT_NAME_RE.test(name) && !name.includes("..");
}
