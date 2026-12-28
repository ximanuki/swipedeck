import { randomBytes } from "node:crypto";
import { envValue } from "./brand-env";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CLARIFY_KNOWN_IDS } from "../shared/clarify-reasons";
import { CLARIFY_REASONS, CLARIFY_VISUAL_STYLES, UNKNOWN_TERMS_MAX, type ClarifyReason, type ClarifyReasonId, type ClarifyVisualStyle } from "../shared/types";
import { agentIdentityKey } from "../shared/bot-name";
import { WORD_MAX } from "../shared/clarify";
import { atomicWrite } from "./lexicon";
import { checkStatePath } from "./security";
import { REDACTION_INPUT_LIMIT, redactSecrets, suggestedWikiKind } from "./wiki";

export { redactSecrets };
const MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 500;
/** The log keeps the start of a note; the agent gets all of it. */
const CAPTURED_NOTE_MAX = 1000;

export function loadClarifyCaptureConfig(env: NodeJS.ProcessEnv, dataDir: string) {
  const explicit = envValue("CLARIFY_CAPTURE_PATH", env)?.trim();
  const flag = envValue("CLARIFY_CAPTURE_ENABLED", env);
  const enabled = flag === "1" || flag === "true";
  const path = explicit || (enabled ? join(dataDir, "clarify-events.jsonl") : null);
  if (!path || path.includes("\0")) return { enabled: false, path: null };
  return { enabled: true, path: resolve(path) };
}

type CaptureStatus = "open" | "promoted" | "dismissed";

export function isCaptureStatus(value: unknown): value is CaptureStatus {
  return value === "open" || value === "promoted" || value === "dismissed";
}

export function validRecordPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 240 || !/^[A-Za-z0-9._/-]+$/.test(value)) return false;
  return !value.includes("..") && value.split("/").every((part) => part && part !== ".") && redactSecrets(value) === value;
}

interface CaptureInput {
  provider: "orca" | "inbox";
  cardId: string;
  source: string;
  reason: ClarifyReason;
  /** `reasons` / `visualStyle` are missing on events saved before they existed. */
  reasons?: ClarifyReasonId[];
  visualStyle?: ClarifyVisualStyle;
  unknownTerms: string[];
  note: string;
  questionExcerpt: string;
}

export interface ClarifyCaptureRecord extends CaptureInput {
  id: string;
  createdAt: string;
  updatedAt: string;
  suggestedWikiKind: (typeof suggestedWikiKind)[ClarifyReason];
  status: CaptureStatus;
  promotedRecordPath?: string;
}

function checkPath(path: string) {
  checkStatePath(path, "clarify events");
  for (let dir = dirname(path); dirname(dir) !== dir; dir = dirname(dir)) {
    // macOS maps these system roots to /private. Still inspect every directory below them.
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) continue;
    if (process.platform === "darwin" && (dir === "/tmp" || dir === "/var") && realpathSync(dir) === "/private" + dir) continue;
    throw new Error("clarify parent is a symlink");
  }
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st?.isSymbolicLink()) throw new Error("clarify file is a symlink");
  if (st && (!st.isFile() || st.size > MAX_BYTES)) throw new Error("invalid clarify file");
  return st;
}

function isEvent(value: unknown): value is ClarifyCaptureRecord {
  if (!value || typeof value !== "object") return false;
  const event = value as Partial<ClarifyCaptureRecord>;
  return typeof event.id === "string" && /^clr_\d+_[a-f0-9]{8}$/.test(event.id) &&
    isCaptureStatus(event.status) && (event.provider === "orca" || event.provider === "inbox") &&
    event.reason !== undefined && CLARIFY_REASONS.includes(event.reason) && event.suggestedWikiKind === suggestedWikiKind[event.reason] &&
    (event.reasons === undefined || (Array.isArray(event.reasons) && event.reasons.length > 0 && event.reasons.every((r) => CLARIFY_KNOWN_IDS.includes(r)))) &&
    (event.visualStyle === undefined || CLARIFY_VISUAL_STYLES.includes(event.visualStyle)) &&
    [event.createdAt, event.updatedAt, event.cardId, event.source, event.note, event.questionExcerpt].every((v) => typeof v === "string") &&
    Array.isArray(event.unknownTerms) && event.unknownTerms.every((v) => typeof v === "string") &&
    (event.promotedRecordPath === undefined || validRecordPath(event.promotedRecordPath));
}

function readEvents(path: string, warn: (message: string) => void): ClarifyCaptureRecord[] {
  if (!checkPath(path)) return [];
  const events: ClarifyCaptureRecord[] = [];
  let skipped = 0;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      skipped++;
      continue;
    }
    if (isEvent(event)) events.push(event);
    else skipped++;
  }
  // Never log raw lines or parse errors, which may contain private text.
  if (skipped) {
    try {
      warn(`[clarify] skipped ${skipped} invalid event(s)`);
    } catch {
      // A broken logger must not prevent subsequent captures.
    }
  }
  return events;
}

function writeEvents(path: string, events: ClarifyCaptureRecord[]) {
  // Disk order is creation order, independent of timestamps and later status edits.
  const lines = events.map((e) => JSON.stringify(e) + "\n");
  let bytes = lines.reduce((sum, line) => sum + Buffer.byteLength(line), 0);
  while (lines.length > MAX_EVENTS || bytes > MAX_BYTES) {
    const index = Math.max(0, events.findIndex((e) => e.status !== "open"));
    bytes -= Buffer.byteLength(lines[index]!);
    lines.splice(index, 1);
    events.splice(index, 1);
  }
  checkPath(path);
  atomicWrite(path, lines.join(""));
}

/**
 * True when the record is about a card of this agent. The agent is the name in `source` (`<name>#<card>`),
 * which every record has, including those saved before per-agent tokens. A source without a card number
 * (card already gone) or with a masked name belongs to no agent.
 */
function belongsTo(event: ClarifyCaptureRecord, agentKey: string): boolean {
  const name = /^(.+)#\d+$/.exec(event.source)?.[1];
  return name !== undefined && agentIdentityKey(name) === agentKey;
}

const clean = (s: string, max: number) => redactSecrets(s.slice(0, REDACTION_INPUT_LIMIT)).trim().slice(0, max);

export class ClarifyCaptureStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly config: ReturnType<typeof loadClarifyCaptureConfig>,
    private readonly warn: (message: string) => void = console.warn,
  ) {}

  get enabled() {
    return this.config.enabled;
  }

  /** With `agentKey`, only that agent's records exist for the caller (events and total). */
  list({ status, reason, limit = 50, agentKey }: { status?: string; reason?: string; limit?: number; agentKey?: string } = {}) {
    const rows = this.config.path ? readEvents(this.config.path, this.warn) : [];
    const filtered = rows.filter((e) =>
      (!status || e.status === status) && (!reason || e.reason === reason || e.reasons?.some((r) => r === reason)) && (agentKey === undefined || belongsTo(e, agentKey)));
    const count = Number.isFinite(limit) ? Math.min(200, Math.max(1, Math.trunc(limit))) : 50;
    return { enabled: this.enabled, events: filtered.reverse().slice(0, count), total: filtered.length };
  }

  private change(fn: (rows: ClarifyCaptureRecord[]) => ClarifyCaptureRecord | null) {
    const path = this.config.path;
    if (!path) return Promise.resolve(null);
    const run = this.queue.then(() => {
      const rows = readEvents(path, this.warn);
      const event = fn(rows);
      if (event) writeEvents(path, rows);
      return event;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  capture(input: CaptureInput) {
    if ((input.provider !== "orca" && input.provider !== "inbox") ||
        (input.reason === "term" && !input.note.trim() && !input.unknownTerms.length)) return Promise.resolve(null);
    return this.change((rows) => {
      const now = new Date();
      const event: ClarifyCaptureRecord = {
        id: "clr_" + now.getTime() + "_" + randomBytes(4).toString("hex"),
        createdAt: now.toISOString(), updatedAt: now.toISOString(),
        provider: input.provider, cardId: clean(input.cardId, 120), source: clean(input.source, 120),
        reason: input.reason, suggestedWikiKind: suggestedWikiKind[input.reason],
        ...(input.reasons ? { reasons: input.reasons } : {}), ...(input.visualStyle ? { visualStyle: input.visualStyle } : {}),
        unknownTerms: input.unknownTerms.slice(0, UNKNOWN_TERMS_MAX).map((t) => clean(t, WORD_MAX)).filter(Boolean),
        note: clean(input.note, CAPTURED_NOTE_MAX), questionExcerpt: clean(input.questionExcerpt, 240), status: "open",
      };
      rows.push(event);
      return event;
    });
  }

  /** With `agentKey`, a record of another agent is as unknown as a missing id. */
  update(id: string, status: CaptureStatus, path?: string, agentKey?: string) {
    if (!isCaptureStatus(status) || (path !== undefined && !validRecordPath(path))) throw new Error("invalid clarify update");
    return this.change((rows) => {
      const event = rows.find((e) => e.id === id);
      if (!event || (agentKey !== undefined && !belongsTo(event, agentKey))) return null;
      event.status = status;
      event.updatedAt = new Date().toISOString();
      if (status !== "promoted") delete event.promotedRecordPath;
      else if (path !== undefined) event.promotedRecordPath = path;
      return event;
    });
  }
}
