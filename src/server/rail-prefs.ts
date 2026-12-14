// Server-side persistence for bot rail order & visibility (~/.swipedeck/rail-prefs.json)
// and external-agent enrichment (first-contact ascending order at the tail of the rail).

import { existsSync, lstatSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import {
  cloneRailPrefs,
  collectRailBots,
  defaultRailPrefs,
  RAIL_PREFS_MAX_BYTES,
  RAIL_PREFS_VERSION,
  sanitizeRailPrefs,
  validateRailPrefsInput,
  type ExternalAgentSighting,
  type RailPrefs,
} from "../shared/rail-prefs";
import type { BotStatus, HistoryRecord } from "../shared/types";
import { DispatchError } from "./card-core";
import { writeFileAtomic, type InboxAskView } from "./inbox";
import { checkStatePath, resolveDataDir } from "./security";

export { RAIL_PREFS_MAX_BYTES };

export function resolveRailPrefsPath(opt: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  if (opt === null) return null;
  const p = opt ?? (env.SWIPEDECK_RAIL_PREFS_PATH?.trim() || join(resolveDataDir(env), "rail-prefs.json"));
  return checkStatePath(p, "rail prefs store");
}

export class RailPrefsStore {
  readonly path: string | null;
  private prefs: RailPrefs = defaultRailPrefs();
  /** True when the on-disk file was unreadable and could not be moved aside; stays memory-only. */
  readOnly = false;
  private readonly log: (msg: string) => void;
  private readonly now: () => number;

  constructor(opts: { path?: string | null; log?: (msg: string) => void; now?: () => number } = {}) {
    this.path = resolveRailPrefsPath(opts.path);
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? Date.now;
    this.load();
  }

  private load(): void {
    if (!this.path || !existsSync(this.path)) return;
    try {
      const st = lstatSync(this.path);
      if (st.isSymbolicLink() || !st.isFile()) throw new Error("rail prefs store must be a regular file");
      if (st.size > RAIL_PREFS_MAX_BYTES) throw new Error(`rail prefs file exceeds ${RAIL_PREFS_MAX_BYTES} bytes`);
      const parsed: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      const clean = sanitizeRailPrefs(parsed);
      if (!clean.ok) throw new Error(clean.reason);
      this.prefs = clean.prefs;
    } catch (e) {
      this.prefs = defaultRailPrefs();
      try {
        renameSync(this.path, `${this.path}.unreadable-${this.now()}`);
        this.log(`[rail-prefs] store unreadable (${(e as Error).message.slice(0, 120)}); moved aside`);
      } catch {
        this.readOnly = true;
        this.log("[rail-prefs] store unreadable and could not be moved aside; staying in memory");
      }
    }
  }

  get(): RailPrefs {
    return cloneRailPrefs(this.prefs);
  }

  set(raw: unknown): RailPrefs {
    const validated = validateRailPrefsInput(raw);
    if (!validated.ok) {
      throw new DispatchError("bad_rail_prefs", validated.error, 400);
    }
    const next: RailPrefs = {
      v: RAIL_PREFS_VERSION,
      order: validated.order,
      hidden: validated.hidden,
      updatedAt: this.now(),
    };
    const serialized = JSON.stringify(next, null, 2) + "\n";
    if (Buffer.byteLength(serialized, "utf8") > RAIL_PREFS_MAX_BYTES) {
      throw new DispatchError("too_large", "rail prefs payload is too large", 413);
    }
    this.prefs = next;
    this.persist(serialized);
    return cloneRailPrefs(this.prefs);
  }

  reset(): RailPrefs {
    return this.set({ v: RAIL_PREFS_VERSION, order: [], hidden: [] });
  }

  private persist(serialized: string): void {
    if (!this.path || this.readOnly) return;
    if (existsSync(this.path)) {
      try {
        if (lstatSync(this.path).isSymbolicLink()) {
          this.readOnly = true;
          this.log("[rail-prefs] refused to write over symlink; staying in memory");
          return;
        }
      } catch {
        /* ignore stat race; writeFileAtomic handles errors */
      }
    }
    try {
      writeFileAtomic(this.path, serialized);
    } catch (e) {
      this.log(`[rail-prefs] write failed: ${(e as Error).message.slice(0, 120)}`);
    }
  }
}

/**
 * Enriches the server's rail bot list with all known external agents (from `history` `source: "inbox"`
 * and inbox asks), placed at the tail in ascending first-contact order.
 */
export function enrichRailBots(opts: {
  baseBots: readonly BotStatus[];
  historyItems: readonly HistoryRecord[];
  inboxAsks?: readonly InboxAskView[];
}): BotStatus[] {
  const sightings: ExternalAgentSighting[] = [];
  const skippedCards = new Set<string>();
  for (const a of opts.inboxAsks ?? []) {
    // Skip withdrawn/cancelled asks and settled built-in SWIPEDECK test cards.
    if (a.status === "cancelled" || (a.agent === "SWIPEDECK" && a.status !== "pending")) {
      skippedCards.add(a.cardId);
      continue;
    }
    const at = a.resolution?.answeredAt !== undefined ? Math.min(a.createdAt, a.resolution.answeredAt) : a.createdAt;
    sightings.push({ agent: a.agent, at });
  }
  for (const h of opts.historyItems) {
    if (h.source !== "inbox" || h.kind === "cancelled" || skippedCards.has(h.cardId)) continue;
    sightings.push({ agent: h.agent, at: h.answeredAt });
  }
  return collectRailBots({ baseBots: opts.baseBots, sightings });
}
