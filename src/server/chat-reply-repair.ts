// Item #406 regression: replies a sync placed long after the bot said them were dated by the read.
// After the follow-up bubbles went live, the first sync placed replies the bot had said hours before
// (after Orca mail, or after Orca's automatic resume) and dated them with the time it read them, so
// they showed at the end of the chat, after the owner's later messages and the bot's later replies.
// This repair dates those bubbles back, at start-up, with a backup and a record to undo it. The
// `swipedeck chat-repair` command undoes it, removes the backups, and prepares the ledger for an
// older SWIPEDECK (see `mergeFollowUps`).
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { CHAT_ATTACH_MAX_COUNT, CHAT_TEXT_MAX } from "../shared/agent-chat";
import { CHAT_WIRE_TEXT_MAX, type ChatLog, type ChatRow } from "./chat-log";
import { writeFileAtomic } from "./inbox";

export interface ReplyTimeFix {
  id: string;
  before: number;
  after: number;
  /** The row's `placedAt` before the repair (absent when it had none). */
  placedBefore?: number;
}

export interface ReplyTimeRepairRecord {
  v: 1;
  reason: string;
  /** A copy of the ledger as it was before the repair. */
  backup: string | null;
  fixes: ReplyTimeFix[];
}

const REASON = "Orca reply bubbles dated later than a reply to a later owner message (#406)";

/**
 * `n` times in order, all after `after`, the last just before `before` (1 ms apart), so bubbles
 * dated back keep their order and never reach the owner's next message. When there is no room
 * between the two, they follow `after` 1 ms apart.
 */
export function datesBefore(after: number, before: number, n: number): number[] {
  const start = Math.max(after + 1, before - n);
  return Array.from({ length: n }, (_, i) => start + i);
}

/** Owner messages that reached the bot: sent with `orca agent send` and found in its journal. */
const reachedBot = (r: ChatRow) => r.role === "owner" && r.transport === "agent" && r.status === "received";

/**
 * Orca reply bubbles whose time is surely wrong, with the time they get instead.
 *
 * The journal keeps a chat in order: every reply to a message was said before the owner's next
 * message reached the bot, so before any reply to that next message. A bubble dated after a reply
 * to a later owner message was therefore dated when it was read, not when it was said. It moves to
 * just before the owner's next message (the latest time the journal allows), and stays after its
 * own message and the bubbles before it under that message. Only owner messages that reached the
 * bot count. Nothing else is touched: no row is removed, owner messages keep their time, and a
 * bubble that only came after a later message (one sent while the bot was still answering) keeps
 * its time. Each moved bubble keeps when it was first placed (`placedAt`), so it stays as new to
 * the owner as it was. Bubbles in `keep` (a repair the owner undid), and those after them under the
 * same message, are never moved.
 */
export function misdatedReplies(rows: readonly ChatRow[], keep: ReadonlySet<string> = new Set()): ReplyTimeFix[] {
  const fixes: ReplyTimeFix[] = [];
  const channels = new Map<string, ChatRow[]>();
  for (const row of rows) {
    const list = channels.get(row.channel);
    if (list) list.push(row);
    else channels.set(row.channel, [row]);
  }
  for (const channelRows of channels.values()) {
    const owners = channelRows.filter(reachedBot).sort((a, b) => a.at - b.at);
    const ownerIds = new Set(owners.map((r) => r.id));
    const replies = channelRows.filter((r) => r.role === "agent" && !!r.replyTo && ownerIds.has(r.replyTo));
    const fixed = new Map<string, number>();
    const atOf = (r: ChatRow) => fixed.get(r.id) ?? r.at;
    // From the latest message back, so a later reply that was itself misdated is fixed first.
    for (let i = owners.length - 1; i >= 0; i--) {
      const parent = owners[i]!;
      const later = owners.slice(i + 1).filter((o) => o.at > parent.at);
      if (!later.length) continue;
      const laterIds = new Set(later.map((o) => o.id));
      let firstLaterReply = Number.POSITIVE_INFINITY;
      for (const r of replies) if (laterIds.has(r.replyTo!)) firstLaterReply = Math.min(firstLaterReply, atOf(r));
      if (!Number.isFinite(firstLaterReply)) continue;
      const chain = replies.filter((r) => r.replyTo === parent.id).sort((a, b) => a.at - b.at);
      // The misdated bubbles are the chain's tail (it is in time order): they go, in order, just
      // before the owner's next message.
      const first = chain.findIndex((r) => r.source === "orca" && r.at > firstLaterReply);
      if (first < 0) continue;
      const kept = chain.slice(0, first);
      const prevAt = kept.length ? kept.at(-1)!.at : parent.at;
      // A bubble whose repair the owner undid (`keep`) stays where it is, and so do the bubbles
      // after it: only the ones before it move.
      const tail = chain.slice(first);
      const stop = tail.findIndex((r) => keep.has(r.id));
      const moved = stop < 0 ? tail : tail.slice(0, stop);
      if (!moved.length) continue;
      const dates = datesBefore(prevAt, later[0]!.at, moved.length);
      moved.forEach((r, k) => {
        const at = dates[k]!;
        if (at >= r.at) return;
        fixed.set(r.id, at);
        fixes.push({ id: r.id, before: r.at, after: at, ...(r.placedAt !== undefined ? { placedBefore: r.placedAt } : {}) });
      });
    }
  }
  return fixes;
}

const repaired = (row: ChatRow, fix: ReplyTimeFix): ChatRow =>
  ({ ...row, at: fix.after, placedAt: Math.max(fix.before, fix.placedBefore ?? fix.before) });

/** `<ledger>.<kind>-<time>` next to the ledger. */
const stampFor = (now: number) => new Date(now).toISOString().replace(/[:.]/g, "-");

/** The repair record that goes with the backup named `<time>` or `<time>-<n>`. */
const recordFile = (path: string, stamp: string) => `${path}.reply-times-${stamp}.json`;

/**
 * Copies the ledger next to itself before a change, never over an existing copy. Named by the time;
 * a copy made in the same millisecond as another takes the next free `-<n>` suffix. A name whose
 * repair record is still there (its backup was removed) is taken too, so no record is written over.
 * Returns the copy and the name part (`<time>` or `<time>-<n>`) its repair record shares.
 */
function backUp(path: string, now: number): { backup: string; stamp: string } {
  const base = stampFor(now);
  for (let n = 0; ; n++) {
    const stamp = n ? `${base}-${n}` : base;
    const backup = `${path}.bak-${stamp}`;
    if (existsSync(recordFile(path, stamp))) continue;
    try {
      copyFileSync(path, backup, constants.COPYFILE_EXCL);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw err;
    }
    chmodSync(backup, 0o600);
    return { backup, stamp };
  }
}

/** Copies the ledger next to itself now (for a change made by hand). */
export function backUpLedger(path: string, now: () => number = Date.now): string {
  return backUp(path, now()).backup;
}

/** Bubbles whose repair the owner undid, kept next to the ledger so no later start repairs them again. */
const undoneFile = (path: string) => `${path}.repair-undone.json`;

/** The ids in `<ledger>.repair-undone.json` (empty when there is none or it is unreadable). */
export function undoneRepairs(path: string | null): Set<string> {
  // Unreadable or malformed: nothing is held back (the repair only ever moves a bubble earlier, and
  // the owner can undo it again).
  if (!path) return new Set();
  try {
    const data = JSON.parse(readFileSync(undoneFile(path), "utf8")) as { v?: number; ids?: unknown };
    return new Set(data?.v === 1 && Array.isArray(data.ids) ? data.ids.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/**
 * Dates misdated Orca reply bubbles back (see `misdatedReplies`). Before the ledger changes, a copy
 * of it is kept next to it (`<ledger>.bak-<time>`), with a record of every change
 * (`<ledger>.reply-times-<time>.json`, for `undoReplyTimeRepair`). When the copy cannot be made,
 * nothing changes. Running it again finds nothing more to do.
 */
export function repairReplyTimes(log: ChatLog, path: string | null, now: () => number = Date.now): ReplyTimeRepairRecord | null {
  const fixes = misdatedReplies(log.all(), undoneRepairs(path));
  if (!fixes.length) return null;
  let backup: string | null = null;
  if (path) {
    if (!existsSync(path)) return null;
    const copy = backUp(path, now());
    backup = copy.backup;
    const record: ReplyTimeRepairRecord = { v: 1, reason: REASON, backup, fixes };
    writeFileAtomic(recordFile(path, copy.stamp), JSON.stringify(record, null, 2) + "\n");
  }
  log.save(...fixes.map((f) => repaired(log.find(f.id)!, f)));
  return { v: 1, reason: REASON, backup, fixes };
}

/**
 * Puts back the times a repair changed, for bubbles that still have the time it gave them. With the
 * ledger's `path`, those bubbles are written to `<ledger>.repair-undone.json` first, so no later start
 * repairs them again (`clean` leaves that file alone).
 */
/**
 * Why `undo` cannot keep its list of undone repairs next to the ledger (something other than a plain
 * file has the name), or null when it can.
 */
export function undoneFileProblem(path: string): string | null {
  const file = undoneFile(path);
  try {
    if (!lstatSync(file).isFile()) return `${file} is not a plain file; move it away, then run this again`;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return `${file} cannot be read (${(err as Error).message})`;
  }
  return null;
}

export function undoReplyTimeRepair(log: ChatLog, record: Pick<ReplyTimeRepairRecord, "fixes">, path: string | null = null): number {
  const problem = path ? undoneFileProblem(path) : null;
  if (problem) throw new Error(problem);
  const rows = record.fixes.flatMap((f) => {
    const row = log.find(f.id);
    if (!row || row.at !== f.after) return [];
    const { placedAt: _placed, ...rest } = row;
    return [{ ...rest, at: f.before, ...(f.placedBefore !== undefined ? { placedAt: f.placedBefore } : {}) }];
  });
  if (path && rows.length) {
    const ids = [...new Set([...undoneRepairs(path), ...rows.map((r) => r.id)])].sort();
    writeFileAtomic(undoneFile(path), JSON.stringify({ v: 1, ids }) + "\n");
  }
  log.save(...rows);
  return rows.length;
}

/** Backups and repair records kept next to the ledger, oldest first. */
export function repairFiles(path: string): { backups: string[]; records: string[] } {
  const dir = dirname(path);
  const base = basename(path);
  // Only plain files: a directory or a link with a matching name is never listed or removed.
  const names = existsSync(dir) ? readdirSync(dir).sort().filter((n) => {
    try { return lstatSync(join(dir, n)).isFile(); } catch { return false; }
  }) : [];
  return {
    backups: names.filter((n) => n.startsWith(`${base}.bak-`)).map((n) => join(dir, n)),
    records: names.filter((n) => n.startsWith(`${base}.reply-times-`) && n.endsWith(".json")).map((n) => join(dir, n)),
  };
}

/** Removes backups and repair records next to the ledger, keeping the newest `keep` of each. */
export function removeRepairFiles(path: string, keep = 0): string[] {
  const { backups, records } = repairFiles(path);
  const drop = (list: string[]) => list.slice(0, Math.max(0, list.length - Math.max(0, keep)));
  const removed = [...drop(backups), ...drop(records)];
  for (const file of removed) rmSync(file, { force: true });
  return removed;
}

/**
 * Prepares the ledger for a SWIPEDECK older than per-reply follow-up bubbles. That version keeps a
 * message's follow-ups in its one `agent-reply-more` bubble and does not know the later ones, so it
 * would place their replies again. Each later bubble is joined into the first one (its text, wire
 * text and attachments, in order) and removed, in one write; nothing of a reply is lost. A copy of
 * the ledger is kept first. Returns how many bubbles were joined.
 */
export function mergeFollowUps(
  log: ChatLog, path: string | null, moreId: (channel: string, parent: string) => string, now: () => number = Date.now,
): { merged: number; backup: string | null } {
  const rows = log.all();
  const groups = new Map<string, { first: ChatRow; extra: ChatRow[] }>();
  for (const row of rows) {
    if (row.role !== "agent" || row.source !== "orca" || !row.replyTo || !row.replySpan) continue;
    const firstId = moreId(row.channel, row.replyTo);
    if (row.id === firstId) continue;
    const first = rows.find((r) => r.id === firstId);
    if (!first || row.replySpan.from === 0) continue;
    const group = groups.get(firstId) ?? { first, extra: [] };
    group.extra.push(row);
    groups.set(firstId, group);
  }
  if (!groups.size) return { merged: 0, backup: null };
  const backup = path && existsSync(path) ? backUp(path, now()).backup : null;
  const joined: ChatRow[] = [];
  const removed = new Set<string>();
  for (const { first, extra } of groups.values()) {
    const parts = [first, ...extra.sort((a, b) => a.replySpan!.from - b.replySpan!.from)];
    const text = parts.map((r) => r.text).join("\n\n");
    const wire = parts.some((r) => r.wireText !== undefined) ? parts.map((r) => r.wireText ?? r.text).join("\n\n") : undefined;
    const attachments = parts.flatMap((r) => r.attachments ?? []);
    const { replySpan: _span, ...rest } = first;
    // Cut to what the ledger keeps; the older version writes the bubble again from the journal anyway.
    joined.push({
      ...rest,
      text: text.slice(0, CHAT_TEXT_MAX),
      ...(wire !== undefined ? { wireText: wire.slice(0, CHAT_WIRE_TEXT_MAX) } : {}),
      ...(attachments.length ? { attachments: attachments.slice(0, CHAT_ATTACH_MAX_COUNT) } : {}),
    });
    for (const r of extra) removed.add(r.id);
  }
  // One write: joined and removed together, so a failure never leaves a reply in two bubbles.
  log.replace(joined, removed);
  return { merged: removed.size, backup };
}
