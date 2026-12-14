import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CLARIFY_REASONS, NOTE_MAX, UNKNOWN_TERMS_MAX, type ClarifyReason } from "../shared/types";
import { WORD_MAX } from "../shared/clarify";
import { atomicWrite } from "./lexicon";
import { checkStatePath } from "./security";
import { redactSecrets, suggestedWikiKind } from "./wiki";

export { redactSecrets };
const MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 500;

export function loadClarifyCaptureConfig(env: NodeJS.ProcessEnv, dataDir: string) {
  const explicit = env.SWIPEDECK_CLARIFY_CAPTURE_PATH?.trim();
  const flag = env.SWIPEDECK_CLARIFY_CAPTURE_ENABLED;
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
  if (typeof value !== "string" || !value || value.length > 240 || redactSecrets(value) !== value) return false;
  if (value.includes("\\") || value.split("/").some((part) => !part || part === "." || part === "..")) return false;
  return /^[A-Za-z0-9._/-]+$/.test(value) || (value.startsWith("records/") && !/[%:?#]/.test(value));
}

interface CaptureInput {
  provider: "orca" | "inbox";
  cardId: string;
  source: string;
  reason: ClarifyReason;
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

function readEvents(path: string): ClarifyCaptureRecord[] {
  if (!checkPath(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => {
    const event: ClarifyCaptureRecord = JSON.parse(line);
    if (!/^clr_\d+_[a-f0-9]{8}$/.test(event.id) || !isCaptureStatus(event.status) ||
        !CLARIFY_REASONS.includes(event.reason) || (event.provider !== "orca" && event.provider !== "inbox")) {
      throw new Error("invalid clarify event");
    }
    return event;
  });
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

const clean = (s: string, max: number) => redactSecrets(s).trim().slice(0, max);

export class ClarifyCaptureStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly config: ReturnType<typeof loadClarifyCaptureConfig>) {}

  get enabled() {
    return this.config.enabled;
  }

  list({ status, reason, limit = 50 }: { status?: string; reason?: string; limit?: number } = {}) {
    const rows = this.config.path ? readEvents(this.config.path) : [];
    const filtered = rows.filter((e) => (!status || e.status === status) && (!reason || e.reason === reason));
    const count = Number.isFinite(limit) ? Math.min(200, Math.max(1, Math.trunc(limit))) : 50;
    return { enabled: this.enabled, events: filtered.reverse().slice(0, count), total: filtered.length };
  }

  private change(fn: (rows: ClarifyCaptureRecord[]) => ClarifyCaptureRecord | null) {
    const path = this.config.path;
    if (!path) return Promise.resolve(null);
    const run = this.queue.then(() => {
      const rows = readEvents(path);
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
        unknownTerms: input.unknownTerms.slice(0, UNKNOWN_TERMS_MAX).map((t) => clean(t, WORD_MAX)).filter(Boolean),
        note: clean(input.note, NOTE_MAX), questionExcerpt: clean(input.questionExcerpt, 240), status: "open",
      };
      rows.push(event);
      return event;
    });
  }

  update(id: string, status: CaptureStatus, path?: string) {
    if (!isCaptureStatus(status) || (path !== undefined && !validRecordPath(path))) throw new Error("invalid clarify update");
    return this.change((rows) => {
      const event = rows.find((e) => e.id === id);
      if (!event) return null;
      event.status = status;
      event.updatedAt = new Date().toISOString();
      if (status !== "promoted") delete event.promotedRecordPath;
      else if (path !== undefined) event.promotedRecordPath = path;
      return event;
    });
  }
}
