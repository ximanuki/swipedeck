// Item #406 regression: replies a sync placed long after the bot said them were dated by the read.
// After the follow-up bubbles went live, the first sync placed replies the bot had said hours before
// (after Orca mail, or after Orca's automatic resume) and dated them with the time it read them, so
// they showed at the end of the chat, after the owner's later messages and the bot's later replies.
// This repair dates those bubbles back, at start-up, with a backup and a record to undo it.
import { chmodSync, constants, copyFileSync, existsSync } from "node:fs";
import type { ChatLog, ChatRow } from "./chat-log";
import { writeFileAtomic } from "./inbox";

export interface ReplyTimeFix {
  id: string;
  before: number;
  after: number;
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
 * Orca reply bubbles whose time is surely wrong, with the time they get instead.
 *
 * The journal keeps a chat in order: every reply to a message was said before the owner's next
 * message reached the bot, so before any reply to that next message. A bubble dated after a reply
 * to a later owner message was therefore dated when it was read, not when it was said. It moves to
 * just before the owner's next message (the latest time the journal allows), and stays after its
 * own message and the bubbles before it under that message. Nothing else is touched: no row is
 * removed, owner messages keep their time, and a bubble that only came after a later message (one
 * sent while the bot was still answering) keeps its time.
 */
export function misdatedReplies(rows: readonly ChatRow[]): ReplyTimeFix[] {
  const fixes: ReplyTimeFix[] = [];
  const channels = new Map<string, ChatRow[]>();
  for (const row of rows) {
    const list = channels.get(row.channel);
    if (list) list.push(row);
    else channels.set(row.channel, [row]);
  }
  for (const channelRows of channels.values()) {
    const owners = channelRows.filter((r) => r.role === "owner").sort((a, b) => a.at - b.at);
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
      const nextOwnerAt = later[0]!.at;
      const chain = replies.filter((r) => r.replyTo === parent.id).sort((a, b) => a.at - b.at);
      let prevAt = parent.at;
      for (const r of chain) {
        let at = r.at;
        if (r.source === "orca" && at > firstLaterReply) at = Math.max(prevAt + 1, nextOwnerAt - 1);
        if (at < r.at) {
          fixed.set(r.id, at);
          fixes.push({ id: r.id, before: r.at, after: at });
        }
        prevAt = at;
      }
    }
  }
  return fixes;
}

/**
 * Dates misdated Orca reply bubbles back (see `misdatedReplies`). Before the ledger changes, a copy
 * of it is kept next to it (`<ledger>.bak-<time>`), with a record of every change
 * (`<ledger>.reply-times-<time>.json`, for `undoReplyTimeRepair`). When the copy cannot be made,
 * nothing changes. Running it again finds nothing more to do.
 */
export function repairReplyTimes(log: ChatLog, path: string | null, now: () => number = Date.now): ReplyTimeRepairRecord | null {
  const fixes = misdatedReplies(log.all());
  if (!fixes.length) return null;
  let backup: string | null = null;
  if (path) {
    if (!existsSync(path)) return null;
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
    backup = `${path}.bak-${stamp}`;
    copyFileSync(path, backup, constants.COPYFILE_EXCL);
    chmodSync(backup, 0o600);
    const record: ReplyTimeRepairRecord = { v: 1, reason: REASON, backup, fixes };
    writeFileAtomic(`${path}.reply-times-${stamp}.json`, JSON.stringify(record, null, 2) + "\n");
  }
  log.save(...fixes.map((f) => ({ ...log.find(f.id)!, at: f.after })));
  return { v: 1, reason: REASON, backup, fixes };
}

/** Puts back the times a repair changed, for bubbles that still have the time it gave them. */
export function undoReplyTimeRepair(log: ChatLog, record: Pick<ReplyTimeRepairRecord, "fixes">): number {
  const rows = record.fixes.flatMap((f) => {
    const row = log.find(f.id);
    return row && row.at === f.after ? [{ ...row, at: f.before }] : [];
  });
  log.save(...rows);
  return rows.length;
}
