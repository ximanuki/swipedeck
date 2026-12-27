import { envValue } from "./brand-env";
import { CLARIFY_REASONS, type ClarifyReason } from "../shared/types";

export const suggestedWikiKind = {
  context: "context",
  visual: "failure",
  consequence: "decision",
  term: "context",
} as const satisfies Record<ClarifyReason, string>;

// Bound work on untrusted text while leaving room beyond the displayed excerpt.
export const REDACTION_INPUT_LIMIT = 8192;

/** Redact before clipping, including truncated PEM output and quoted JSON fields. */
export function redactSecrets(text: string): string {
  return text
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[REDACTED]")
    .replace(/\bBearer\s+[^\s"',}]+/gi, "[REDACTED]")
    // Only scan each base64url run once, even if it contains thousands of "eyJ" prefixes.
    .replace(/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[REDACTED]")
    .replace(/(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}|(?:sk-|AIza)[A-Za-z0-9_-]{20,}|xox[bpas]-[0-9A-Za-z-]{10,}/g, "[REDACTED]")
    .replace(/(?:password|passwd|secret|api[_-]?key|(?:access[_-]?)?token)["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S+)/gi, "[REDACTED]")
    .replace(/[\r\n\t]+/g, " ");
}

export function wikiHint({ reason, note, unknownTerms }: { reason: string; note: string | null; unknownTerms: string[] }): string {
  const enabled = envValue("WIKI_WAKARAN_HINT");
  if (enabled !== "1" && enabled !== "true") return "";
  const key = CLARIFY_REASONS.find((r) => r === reason);
  if (!key || (key === "term" && !note?.trim())) return "";
  const label = envValue("WIKI_CLI_NAME") ?? "";
  const cli = /^[a-zA-Z0-9._-]+$/.test(label) ? label : "llm-wiki";
  const terms = unknownTerms.map(redactSecrets).filter((t) => t && !t.includes("[REDACTED]"));
  const crossRef = terms.length ? " --terms '" + terms.join(",").replaceAll("'", "'\\''") + "'" : "";
  return "Wiki: After resolving this with the owner, record a recurring premise gap, explanation failure or decision pattern only if it fits context/failure/decision/measurement. " +
    "Include a verbatim quote and zero secrets. " + cli + " wakaran record --reason " + key + " --kind " + suggestedWikiKind[key] + crossRef;
}
