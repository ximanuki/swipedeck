// The owner's incident-report taps: one JSON line per tap in the file named by SWIPEDUCK_INCIDENTS_PATH.
// Append only. Nothing here answers a card, notifies anyone or reaches the asking bot.

import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Card, IncidentSeverity } from "../shared/types";
import { DispatchError } from "./card-core";
import { checkStatePath } from "./security";
import { askIdOfCard } from "./target-guard";

/** Exactly these 15 keys, in this order. What is not known stays null; nothing is guessed. */
export interface IncidentEntry {
  id: string;
  ts: string;
  bot: string | null;
  item: number | null;
  quote: string | null;
  artifact: string | null;
  trace_ref: string | null;
  recovery: null;
  cause_type: "unknown";
  cluster_hint: null;
  stage: "L1_pool";
  severity: IncidentSeverity | null;
  /** Always follows `severity`: only the owner's own tap sets one. */
  severity_confirmed: boolean;
  negative_flips: null;
  wiki_record: null;
}

/** `2026-12-28T06:15:22+09:00`, whatever the server's own time zone is. */
export function jstTimestamp(ms: number): string {
  return new Date(ms + 9 * 3600_000).toISOString().slice(0, 19) + "+09:00";
}

export interface IncidentInput {
  card: Pick<Card, "id" | "botName" | "itemNumber" | "eventId">;
  note?: string | null;
  severity?: IncidentSeverity | null;
  /** Files and URLs known to be on the card. */
  artifacts: readonly string[];
}

export function buildIncident({ card, note, severity = null, artifacts }: IncidentInput, now: number): IncidentEntry {
  const ts = jstTimestamp(now);
  const askId = askIdOfCard(card);
  const idPart = (askId ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "card";
  return {
    id: `swipeduck-${ts.slice(0, 10).replaceAll("-", "")}-${idPart}-${randomBytes(4).toString("hex")}`,
    ts,
    bot: card.botName || null,
    // An inbox card has a number of its own, which is not an Orca item.
    item: card.id.startsWith("orca:") && Number.isSafeInteger(card.itemNumber) && card.itemNumber > 0 ? card.itemNumber : null,
    quote: note?.trim() ? note : null,
    artifact: artifacts.join("; ") || null,
    trace_ref: askId ? `ask:${askId}` : null,
    recovery: null,
    cause_type: "unknown",
    cluster_hint: null,
    stage: "L1_pool",
    severity,
    severity_confirmed: severity !== null,
    negative_flips: null,
    wiki_record: null,
  };
}

/** The file a path leads to, with every link on the way followed. The last parts may not exist yet. */
function realTarget(path: string): string {
  try {
    return realpathSync.native(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("dangling link");
    return join(realTarget(dirname(path)), basename(path));
  }
}

/** llm-wiki/calibration holds sealed statistics that must never receive an incident. */
const CALIBRATION = /(?:^|[\\/])llm-wiki[\\/]calibration[\\/]/i;

export class IncidentPool {
  private readonly path: string | null;

  constructor(path: string | null | undefined, private readonly now: () => number = Date.now) {
    this.path = path?.trim() || null;
  }

  /** A path was given (it may still be refused). */
  get configured(): boolean {
    return this.path !== null;
  }

  /** A tap would be written: the button is shown. */
  get enabled(): boolean {
    if (!this.path) return false;
    try {
      this.target(this.path);
      return true;
    } catch {
      return false;
    }
  }

  private target(path: string): string {
    try {
      const real = realTarget(checkStatePath(path, "incidents"));
      if (!CALIBRATION.test(path) && !CALIBRATION.test(real)) return real;
    } catch {
      /* refused below, without naming the path */
    }
    throw new DispatchError("incidents_path_refused", "the configured incident file is not allowed; nothing was logged", 403);
  }

  /** Appends one line and returns its id. */
  record(input: IncidentInput): string {
    if (!this.path) throw new DispatchError("incidents_disabled", "incident logging is off on this server", 404);
    const file = this.target(this.path);
    const entry = buildIncident(input, this.now());
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const fd = openSync(file, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT, 0o600);
      try {
        const st = fstatSync(fd);
        if (!st.isFile()) throw new Error("not a file");
        const last = Buffer.alloc(1);
        // A file edited by hand may end without a newline: this line must not run into the one before.
        const open = st.size > 0 && readSync(fd, last, 0, 1, st.size - 1) === 1 && last[0] !== 0x0a;
        // One write of the whole line, so lines of simultaneous taps never mix.
        const line = Buffer.from((open ? "\n" : "") + JSON.stringify(entry) + "\n");
        if (writeSync(fd, line) !== line.length) throw new Error("short write");
      } finally {
        closeSync(fd);
      }
    } catch {
      throw new DispatchError("incidents_write_failed", "the incident could not be saved", 500);
    }
    return entry.id;
  }
}
