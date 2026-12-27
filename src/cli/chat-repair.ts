// `swipeduck chat-repair`: the chat ledger's repairs, by hand (item #406).
//
//   swipeduck chat-repair list                       backups and repair records next to the ledger
//   swipeduck chat-repair undo <record.json>         put back the reply times a start-up repair changed (and
//                                                    keep them: later starts do not repair those again)
//   swipeduck chat-repair clean [--keep <n>] --yes   remove backups and records (keeps the newest n)
//   swipeduck chat-repair merge-follow-ups           before running an older SwipeDuck: join the later
//                                                    follow-up bubbles into the first, so it never places
//                                                    their replies again
//
// `undo` and `merge-follow-ups` write the ledger: the server must be stopped (a running server keeps
// the ledger in memory and would write over the change). Anything taking connections on the server's
// address (SWIPEDUCK_HOST / SWIPEDUCK_PORT, and 127.0.0.1) counts as running. Both keep a copy first.
// `--ledger <path>` names another ledger (default: <data dir>/history.json.messages).
import { envValue } from "../server/brand-env";
import "../server/inbox"; // loads the server modules in their usual order
import { existsSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { followUpBubbleId } from "../server/agent-channels";
import { ChatLog } from "../server/chat-log";
import {
  backUpLedger,
  mergeFollowUps,
  removeRepairFiles,
  repairFiles,
  undoReplyTimeRepair,
  undoneFileProblem,
  type ReplyTimeRepairRecord,
} from "../server/chat-reply-repair";
import { resolveHistoryPath } from "../server/history";

export interface ChatRepairDeps {
  out?: (line: string) => void;
  env?: NodeJS.ProcessEnv;
  /** Whether a SwipeDuck server answers on the configured port (it must be stopped to write). */
  serverRunning?: () => Promise<boolean>;
}

/** Where a server started with these settings listens (the address `doctor` checks), and 127.0.0.1. */
export function serverAddresses(env: NodeJS.ProcessEnv): Array<{ host: string; port: number }> {
  const port = Number(envValue("PORT", env) ?? 4177) || 4177;
  const raw = envValue("HOST", env)?.trim() || "127.0.0.1";
  const host = raw === "0.0.0.0" || raw === "::" ? "127.0.0.1" : raw.replace(/^\[|\]$/g, "");
  return [...new Set([host, "127.0.0.1"])].map((h) => ({ host: h, port }));
}

/**
 * Whether anything takes a connection at `host:port`. Only a refused connection says no server is
 * there: one that is slow to answer, or does not answer in time, counts as running, so a change
 * is never written under a live server.
 */
export function portInUse(host: string, port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (inUse: boolean) => { socket.destroy(); resolve(inUse); };
    socket.setTimeout(timeoutMs, () => done(true));
    socket.once("connect", () => done(true));
    socket.once("error", (err: NodeJS.ErrnoException) =>
      done(!(err.code === "ECONNREFUSED" || err.code === "EADDRNOTAVAIL" || err.code === "ENOTFOUND" ||
        err.code === "EHOSTUNREACH" || err.code === "ENETUNREACH")));
  });
}

async function probeServer(env: NodeJS.ProcessEnv): Promise<boolean> {
  for (const { host, port } of serverAddresses(env)) if (await portInUse(host, port)) return true;
  return false;
}

function readRecord(path: string): ReplyTimeRepairRecord | null {
  try {
    const data = JSON.parse(readFileSync(path, "utf8")) as ReplyTimeRepairRecord;
    if (data?.v !== 1 || !Array.isArray(data.fixes)) return null;
    const ok = data.fixes.every((f) => typeof f?.id === "string" && Number.isFinite(f.before) && Number.isFinite(f.after) &&
      (f.placedBefore === undefined || Number.isFinite(f.placedBefore)));
    return ok ? data : null;
  } catch {
    return null;
  }
}

export async function runChatRepair(rest: string[], flags: Record<string, string | true>, deps: ChatRepairDeps = {}): Promise<number> {
  const out = deps.out ?? ((l: string) => console.log(l));
  const env = deps.env ?? process.env;
  const [sub = "list", arg] = rest;
  const ledger = typeof flags.ledger === "string" ? flags.ledger : (resolveHistoryPath(undefined, env) ?? "") + ".messages";
  const mustBeStopped = async () => {
    if (flags.force === true) return true;
    if (await (deps.serverRunning ?? (() => probeServer(env)))()) {
      out("The SwipeDuck server seems to be running (its port takes connections). Stop it first (swipeduck service uninstall, or end `swipeduck start`), then run this again. --force skips this check.");
      return false;
    }
    return true;
  };
  const openLog = () => {
    if (!existsSync(ledger)) { out(`no chat ledger at ${ledger}`); return null; }
    const log = new ChatLog(ledger);
    if (!log.all().length) { out(`the chat ledger at ${ledger} is empty or unreadable; nothing changed`); return null; }
    return log;
  };

  switch (sub) {
    case "list": {
      const { backups, records } = repairFiles(ledger);
      out(`ledger: ${ledger}`);
      out(`backups (${backups.length}):`);
      for (const b of backups) out(`  ${b}`);
      out(`repair records (${records.length}):`);
      for (const r of records) out(`  ${r}  (${readRecord(r)?.fixes.length ?? "unreadable"} change(s))`);
      return 0;
    }
    case "undo": {
      if (!arg) { out("usage: swipeduck chat-repair undo <record.json>  (see: swipeduck chat-repair list)"); return 2; }
      const record = readRecord(arg);
      if (!record) { out(`not a repair record: ${arg}`); return 2; }
      if (!(await mustBeStopped())) return 1;
      const log = openLog();
      if (!log) return 1;
      const problem = undoneFileProblem(ledger);
      if (problem) { out(`nothing changed: ${problem}`); return 1; }
      const backup = backUpLedger(ledger);
      const undone = undoReplyTimeRepair(log, record, ledger);
      out(`put back ${undone} of ${record.fixes.length} reply time(s); backup ${backup}` +
        (undone < record.fixes.length ? " (the rest were changed again or are gone, and were left as they are)" : "") +
        (undone ? `; they are kept as they are from now on (${ledger}.repair-undone.json)` : ""));
      return 0;
    }
    case "clean": {
      const keep = flags.keep === undefined ? 0 : Number(flags.keep);
      if (!Number.isInteger(keep) || keep < 0) { out("--keep must be a whole number, 0 or more"); return 2; }
      const { backups, records } = repairFiles(ledger);
      const drop = (list: string[]) => list.slice(0, Math.max(0, list.length - keep));
      const doomed = [...drop(backups), ...drop(records)];
      if (!doomed.length) { out("nothing to remove"); return 0; }
      if (flags.yes !== true) {
        out(`would remove ${doomed.length} file(s) (run again with --yes):`);
        for (const f of doomed) out(`  ${f}`);
        return 0;
      }
      const removed = removeRepairFiles(ledger, keep);
      out(`removed ${removed.length} file(s)`);
      return 0;
    }
    case "merge-follow-ups": {
      if (!(await mustBeStopped())) return 1;
      const log = openLog();
      if (!log) return 1;
      const { merged, backup } = mergeFollowUps(log, ledger, followUpBubbleId);
      out(merged ? `joined ${merged} follow-up bubble(s) into the first under their message; backup ${backup}` : "nothing to join");
      return 0;
    }
    default:
      out("usage: swipeduck chat-repair <list|undo <record.json>|clean [--keep <n>] [--yes]|merge-follow-ups> [--ledger <path>]");
      return 2;
  }
}
