// Trusted, server-local configuration. Validate the whole file before looking up a
// preset, including unused definitions. Never interpolate a command or re-split argv.
import { envValue } from "./brand-env";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { checkStatePath, resolveDataDir } from "./security";
import { CONTROL, object, only, paramName, positive, SLUG, validRepo } from "./action-input";

type ParamRule = { pattern: RegExp; maxLength: number; required: boolean; allowLeadingDash: boolean };
type Check = { type: "itemVersion"; itemId: number } | { type: "ghPrClean"; repo: string; prNumber: number };
interface Preset {
  irreversible: boolean;
  timeoutMs: number;
  command: string;
  argsTemplate: string[];
  schema: Map<string, ParamRule>;
  preflight?: Check;
}
function invalid(): never { throw new Error("Invalid preset"); }

/**
 * Deliberately small, linear-time regex grammar. One repeated character/class
 * with fixed literals on either side, or an alternation of literal names.
 * No nested groups, ambiguous adjacent repetitions, lookarounds or backrefs.
 */
function safePattern(pattern: unknown): RegExp {
  if (typeof pattern !== "string" || CONTROL.test(pattern)) invalid();
  let body = pattern.replace(/^\^/, "").replace(/\$$/, "");
  if (/^\((?:\?:)?[A-Za-z0-9_.-]+(?:\|[A-Za-z0-9_.-]+)+\)$/.test(body)) {
    body = body.replaceAll(".", "\\.");
  } else {
    const atom = /(?:\[(?:\\[\w.\-]|[^\\\[\]])+\]|\\[dws.\-]|[A-Za-z0-9_/: -]|\.)/y;
    const quantifier = /(?:[?*+]|\{\d+(?:,\d*)?\})/y;
    let repeats = 0;
    for (let i = 0; i < body.length;) {
      atom.lastIndex = i;
      if (!atom.test(body)) invalid();
      i = atom.lastIndex;
      quantifier.lastIndex = i;
      if (quantifier.test(body)) {
        if (++repeats > 1) invalid();
        i = quantifier.lastIndex;
      }
    }
  }
  if (!body) invalid();
  return new RegExp("^(?:" + body + ")$", "u");
}

function check(raw: unknown): Check {
  if (!object(raw)) invalid();
  if (raw.type === "itemVersion" && only(raw, ["type", "itemId"]) && positive(raw.itemId))
    return { type: raw.type, itemId: raw.itemId };
  if (raw.type === "ghPrClean" && only(raw, ["type", "repo", "prNumber"]) && validRepo(raw.repo) && positive(raw.prNumber))
    return { type: raw.type, repo: raw.repo, prNumber: raw.prNumber };
  invalid();
}

const placeholder = /\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g;
const unsafeProgram = /^(?:(?:ba|da|z|k|c|tc|fi|a)?sh|fish|env|sudo|doas|xargs|eval|exec|busybox|osascript|powershell|pwsh|cmd|node|bun|deno|ruby|perl|python[\d.]*)(?:\.exe)?$/i;
const text = (v: unknown): v is string => typeof v === "string" && !CONTROL.test(v) && !!v.trim();

function parsePreset(v: unknown): Preset {
  if (!object(v) || !only(v, ["id", "label", "irreversible", "timeoutMs", "command", "argsTemplate", "paramsSchema", "preflight"])) invalid();
  const { label, irreversible, timeoutMs, command, argsTemplate, paramsSchema = {} } = v;
  if (!object(label) || !only(label, ["ja", "en"]) || !text(label.ja) || !text(label.en) ||
      (irreversible !== undefined && typeof irreversible !== "boolean") || !positive(timeoutMs) ||
      !text(command) || (!isAbsolute(command) && !["orca", "gh"].includes(command)) || unsafeProgram.test(basename(command)) ||
      !Array.isArray(argsTemplate) || !object(paramsSchema)) invalid();
  if (isAbsolute(command)) {
    if (/[{}]/.test(command) || command.split("/").includes("..")) invalid();
    const executable = lstatSync(command, { throwIfNoEntry: false });
    if (executable && unsafeProgram.test(basename(realpathSync(command)))) invalid();
  }
  const schema = new Map<string, ParamRule>();
  for (const [key, rule] of Object.entries(paramsSchema)) {
    if (!paramName(key) || !object(rule) || !only(rule, ["pattern", "maxLength", "required", "allowLeadingDash"]) ||
        !positive(rule.maxLength) || typeof rule.required !== "boolean" ||
        (rule.allowLeadingDash !== undefined && typeof rule.allowLeadingDash !== "boolean")) invalid();
    schema.set(key, { pattern: safePattern(rule.pattern), maxLength: rule.maxLength, required: rule.required, allowLeadingDash: rule.allowLeadingDash === true });
  }
  for (const arg of argsTemplate) {
    if (typeof arg !== "string" || CONTROL.test(arg) || arg === "--force") invalid();
    const remainder = arg.replace(placeholder, (_, key) => {
      if (!schema.has(key)) invalid();
      return "";
    });
    if (/[{}]/.test(remainder)) invalid();
  }
  return { command, argsTemplate, schema, irreversible: irreversible === true, timeoutMs: Math.min(timeoutMs, 30_000),
    ...(v.preflight !== undefined ? { preflight: check(v.preflight) } : {}) };
}

export function loadPreset(id: string): Preset | undefined {
  try {
    const path = envValue("ACTION_PRESETS_PATH") ?? join(resolveDataDir(), "action-presets.json");
    if (!lstatSync(checkStatePath(path, "action presets")).isFile()) return;
    const file: unknown = JSON.parse(readFileSync(path, "utf8"));
    const rows = object(file) && only(file, ["presets"]) ? file.presets : file;
    if (!Array.isArray(rows)) return;
    const presets = new Map<string, Preset>();
    for (const row of rows) {
      if (!object(row) || !text(row.id) || !SLUG.test(row.id) || presets.has(row.id)) return;
      presets.set(row.id, parsePreset(row));
    }
    return presets.get(id);
  } catch { return; }
}

export function presetArgs(preset: Preset, params: Record<string, string> = {}): string[] | null {
  if (Object.keys(params).some(key => !preset.schema.has(key))) return null;
  for (const [key, rule] of preset.schema) {
    const value = Object.hasOwn(params, key) ? params[key] : undefined;
    if (value === undefined && !rule.required) continue;
    if (value === undefined || (rule.required && !value.trim()) || CONTROL.test(value) ||
        (!rule.allowLeadingDash && value.trimStart().startsWith("-")) ||
        value.length > rule.maxLength || !rule.pattern.test(value)) return null;
  }
  const args = preset.argsTemplate.map(arg => arg.replace(placeholder, (_, key) => Object.hasOwn(params, key) ? params[key]! : ""));
  if (args.includes("--force")) return null;
  return args;
}
