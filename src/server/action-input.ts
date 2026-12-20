// The public grammar contains no executable, flags, environment or working directory.
// Use the same validator for HTTP, MCP, persisted options and Orca directives.
import { ACTION_IDS, ACTION_REASONS, ACTION_STATUSES, type ActionOutcome, type WhitelistedAction } from "../shared/types";

const FORBIDDEN = new Set(["__proto__", "constructor", "prototype", "command", "cmd", "shell", "script", "argv", "args", "exec", "eval", "sh", "bash", "env", "cwd"]);
export const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
export const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
export const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
export const paramName = (s: string) => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(s) && !FORBIDDEN.has(s.toLowerCase());
export const validRepo = (v: unknown): v is string =>
  typeof v === "string" && !v.includes("..") && /^(?!-)[A-Za-z0-9_.-]+\/(?!-)[A-Za-z0-9_.-]+$/.test(v) && !CONTROL.test(v);
export function only(o: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(o).every(k => allowed.includes(k));
}

function invalid(): never { throw new Error("Invalid or unsupported option action"); }

/** Iterative so an arbitrarily deep JSON value cannot overflow the call stack. */
export function validateAskKeys(raw: unknown, inbox = true): void {
  const stack = [raw];
  while (stack.length) {
    const v = stack.pop();
    if (!v || typeof v !== "object") continue;
    if (!Array.isArray(v) && !object(v)) invalid();
    for (const [k, value] of Object.entries(v)) {
      if (FORBIDDEN.has(k.toLowerCase()) || CONTROL.test(k)) invalid();
      if (k === "action") {
        if (!Object.hasOwn(v, "label")) invalid();
        validateAction(value, inbox);
        continue; // The discriminated action validator also checks every parameter key.
      }
      if (value && typeof value === "object") stack.push(value);
    }
  }
}

function line(v: unknown): string {
  if (typeof v !== "string" || CONTROL.test(v) || !v.trim() || v.trim().startsWith("-") || [...v.trim()].length > 200) invalid();
  return v.trim();
}
function sha(v: unknown): string {
  if (typeof v !== "string" || v.length !== 40 || !/^[a-fA-F0-9]{40}$/.test(v)) invalid();
  return v.toLowerCase();
}
export function validateAction(raw: unknown, inbox: boolean): WhitelistedAction {
  if (!object(raw)) invalid();
  const { id, itemId, expectedVersion, onSelect, repo, prNumber, method, deleteBranch, presetId, params } = raw;
  if (expectedVersion !== undefined && !positive(expectedVersion)) invalid();
  switch (id) {
    case "record_only":
      if (!only(raw, ["id", "onSelect"]) || (onSelect !== undefined && onSelect !== "done" && onSelect !== "none")) invalid();
      return { id, ...(onSelect ? { onSelect } : {}) };
    case "item_done":
    case "item_wait":
    case "item_cancel": {
      if (!only(raw, ["id", "itemId", "expectedVersion", id === "item_cancel" ? "reason" : "note"])) invalid();
      if (itemId !== undefined && !positive(itemId)) invalid();
      if (inbox && (!itemId || !expectedVersion)) invalid();
      const target = { ...(itemId ? { itemId } : {}), ...(expectedVersion ? { expectedVersion } : {}) };
      if (id === "item_cancel") return { id, ...target, reason: line(raw.reason) };
      if (id === "item_wait") return { id, ...target, note: line(raw.note) };
      return { id, ...target, ...(raw.note !== undefined ? { note: line(raw.note) } : {}) };
    }
    case "gh_pr_merge":
      if (!only(raw, ["id", "repo", "prNumber", "expectedHeadSha", "method", "deleteBranch"]) ||
          !validRepo(repo) || !positive(prNumber) ||
          (method !== undefined && method !== "squash" && method !== "merge" && method !== "rebase") ||
          (deleteBranch !== undefined && typeof deleteBranch !== "boolean")) invalid();
      return { id, repo, prNumber, expectedHeadSha: sha(raw.expectedHeadSha), method: method ?? "squash", ...(deleteBranch ? { deleteBranch } : {}) };
    case "preset_runbook":
      if (!only(raw, ["id", "presetId", "expectedVersion", "expectedHeadSha", "params"]) ||
          typeof presetId !== "string" || !SLUG.test(presetId) || CONTROL.test(presetId)) invalid();
      if (params !== undefined && (!object(params) || !Object.entries(params).every(([k,v]) => paramName(k) && typeof v === "string" && !CONTROL.test(v)))) invalid();
      return { id, presetId, ...(expectedVersion ? { expectedVersion } : {}),
        ...(raw.expectedHeadSha !== undefined ? { expectedHeadSha: sha(raw.expectedHeadSha) } : {}),
        ...(params ? { params: { ...params } as Record<string, string> } : {}) };
    default: invalid();
  }
}

const ALIASES = new Map(Object.entries({ pr: "prNumber", sha: "expectedHeadSha", preset: "presetId", item: "itemId", version: "expectedVersion" }));
export function actionDirective(segment: string, inbox: boolean): WhitelistedAction {
  const m = /^action:([a-z_]+)(?:\(([^()]*)\))?$/.exec(segment);
  if (!m || CONTROL.test(segment)) invalid();
  const raw: Record<string, unknown> = { id: m[1] };
  for (const part of m[2]?.split(",") ?? []) {
    const match = /^([A-Za-z]+)=([^=]+)$/.exec(part.trim());
    if (!match || !paramName(match[1]!)) invalid();
    const key = ALIASES.get(match[1]!) ?? match[1]!;
    if (Object.hasOwn(raw, key)) invalid();
    const value = match[2]!.trim();
    raw[key] = ["itemId", "expectedVersion", "prNumber"].includes(key) && /^[1-9]\d*$/.test(value) ? Number(value)
      : key === "deleteBranch" && /^(true|false)$/.test(value) ? value === "true" : value;
  }
  // Bare Orca shorthand has a fixed audit reason, never text inferred from a label.
  if (!inbox && !m[2]) {
    if (raw.id === "item_cancel") raw.reason = "Owner requested cancellation via SWIPEDECK";
    if (raw.id === "item_wait") raw.note = "Owner requested waiting via SWIPEDECK";
  }
  return validateAction(raw, inbox);
}

/** Reconstruct only allowlisted scalar fields on every disk/telemetry boundary. */
export function cleanActionOutcome(v: unknown): ActionOutcome | undefined {
  if (!object(v)) return;
  const { actionId, status, reasonCode, durationMs } = v as unknown as ActionOutcome;
  if (!ACTION_IDS.includes(actionId) || !ACTION_STATUSES.includes(status) || !Number.isSafeInteger(durationMs) || durationMs < 0) return;
  if (status === "executed") return { actionId, status, durationMs };
  if (!reasonCode || !ACTION_REASONS.includes(reasonCode) || (status === "escalated") !== reasonCode.startsWith("escalated_")) return;
  return { actionId, status, reasonCode, durationMs, ...(status !== "escalated" ? { fallbackWake: true } : {}) };
}
