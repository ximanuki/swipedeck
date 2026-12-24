// SWIPEDECK MCP server over stdio (newline-delimited JSON-RPC 2.0).
//   stdout: JSON-RPC messages only. Every diagnostic goes to stderr.
//
//   SWIPEDECK_URL                    SWIPEDECK server (default http://127.0.0.1:4177; http/https only)
//   SWIPEDECK_INBOX_TOKEN            inbox Bearer token, or
//   SWIPEDECK_INBOX_TOKEN_FILE       file holding it (default <SWIPEDECK_DATA_DIR or ~/.swipedeck>/inbox-token)
//   SWIPEDECK_AGENT_NAME             default `agent` label for ask_owner
//   SWIPEDECK_MCP_MAX_WAIT_SECONDS   optional single-RPC wait cap override (clamped 5..120, default 45)
//
// Entry points: `bun src/mcp/index.ts`, `bun run mcp`, or `swipedeck mcp` (src/cli.ts).

import { readFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import pkg from "../../package.json";
import { createMcpHandler, INVALID_REQUEST, resolveMaxRpcWaitSeconds } from "./protocol";

export function tokenFilePath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.SWIPEDECK_INBOX_TOKEN_FILE?.trim();
  if (explicit) return explicit;
  const dataDir = env.SWIPEDECK_DATA_DIR?.trim() || join(homedir(), ".swipedeck");
  return join(dataDir, "inbox-token");
}

/** Read on every call: the server mints the file on its first start, which may come after this process. */
export function readToken(env: NodeJS.ProcessEnv = process.env): string | null {
  const fromEnv = env.SWIPEDECK_INBOX_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  try {
    return readFileSync(tokenFilePath(env), "utf8").trim() || null;
  } catch {
    return null;
  }
}

/**
 * Once the client is gone, quick calls (one local HTTP round trip) get this long to answer before every
 * remaining call (a long ask_owner wait) is aborted. The client is shutting down, so it stays short.
 */
const SHUTDOWN_GRACE_MS = 1000;
/** Calls are waited for this long after the client is gone, even when an aborted one never unwinds. */
const SHUTDOWN_LIMIT_MS = 2000;
/**
 * A client that closed stdin may still be reading. The answers written so far are finished first, however
 * long that takes; a reader that takes nothing for this long is not one, and the rest is dropped.
 */
const DRAIN_STALL_MS = 2000;
/** Answers go out in pieces of this size, one at a time: Bun does not tell how far a larger write has got. */
const WRITE_CHUNK = 64 * 1024;
/**
 * How often to look for a client that went away without closing stdin. With SHUTDOWN_LIMIT_MS the bridge
 * is gone within 4 s (there is nobody left to write for); each look is one system call, so an idle bridge stays idle.
 */
const CLIENT_CHECK_MS = 2000;
/**
 * Unread diagnostics kept in memory; later lines are dropped until the client reads. Hosts may never read
 * stderr, and 64 KiB (as much as a macOS or Linux pipe holds) is hundreds of lines.
 */
const LOG_BACKLOG_MAX = 64 * 1024;
/**
 * Longest line accepted on stdin, in UTF-16 units. The server refuses a body over 64 KiB, and JSON escapes
 * (\u0000) make at most 6 characters of one byte, so one usable call stays under 384 KiB. 4 MiB leaves room
 * for a batch of ten.
 */
const LINE_MAX = 4 * 1024 * 1024;

/**
 * True when nothing can read stdout any more. An empty write sends no byte, and fails with EPIPE then.
 * Linux reports it that way for sockets only; a plain pipe there shows it at the next real message.
 */
function stdoutGone(): boolean {
  try {
    writeSync(1, new Uint8Array(0));
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPIPE";
  }
}

/**
 * Runs the stdio bridge until its client is gone (stdin ends or stdout has no reader), writes out what a
 * client that still reads is owed, then exits the process. Silence is never a reason to exit, and cards already on the deck stay.
 */
export function runStdioMcp(): void {
  // A failed stderr write must stay here. Unhandled, it reaches uncaughtException below, which logs, which
  // fails again: that loop starves every timer and grew one orphaned bridge to 44 GB (#568).
  let logGone = false;
  let logBacklog = 0;
  process.stderr.on("error", () => {
    logGone = true;
  });
  const log = (m: string): void => {
    if (logGone || logBacklog > LOG_BACKLOG_MAX) return;
    const line = `${m}\n`;
    logBacklog += line.length;
    process.stderr.write(line, (err) => {
      logBacklog -= line.length;
      if (err) logGone = true;
    });
  };
  const unwritten: Uint8Array[] = [];
  let writing = false;
  let outGone = false;
  /** Told whenever a piece went out or stdout broke; set only while the bridge is closing. */
  let onWritten: (() => void) | undefined;
  const pump = (): void => {
    // A callback may come before write() returns: the loop then goes on, without a deeper call.
    while (!writing && !outGone && unwritten.length) {
      writing = true;
      process.stdout.write(unwritten.shift()!, (err) => {
        writing = false;
        if (err) outGone = true;
        onWritten?.();
        pump();
      });
    }
  };
  const send = (msg: unknown): void => {
    const bytes = Buffer.from(JSON.stringify(msg) + "\n");
    for (let i = 0; i < bytes.length; i += WRITE_CHUNK) unwritten.push(bytes.subarray(i, i + WRITE_CHUNK));
    pump();
  };
  /** Settles when everything is written, when nobody can read it, or when nothing moved for DRAIN_STALL_MS. */
  const drained = (): Promise<void> =>
    new Promise((resolve) => {
      let stalled: ReturnType<typeof setTimeout>;
      onWritten = () => {
        clearTimeout(stalled);
        if (outGone || (!writing && !unwritten.length)) resolve();
        else stalled = setTimeout(resolve, DRAIN_STALL_MS);
      };
      onWritten();
    });
  const maxRpcWaitSeconds = resolveMaxRpcWaitSeconds(process.env.SWIPEDECK_MCP_MAX_WAIT_SECONDS);
  const handler = createMcpHandler({
    baseUrl: process.env.SWIPEDECK_URL?.trim() || "http://127.0.0.1:4177",
    readToken: () => readToken(),
    agentName: process.env.SWIPEDECK_AGENT_NAME?.trim() || undefined,
    version: (pkg as { version?: string }).version ?? "0.0.0",
    maxRpcWaitSeconds,
    notify: send,
    log,
  });

  // The bridge is long-lived (one process per MCP client session): a stray rejection or exception from a
  // transient network failure (server restart, sleep/wake) is logged to stderr and never kills it.
  process.on("unhandledRejection", (reason) => {
    log(`[swipedeck-mcp] unhandled rejection (ignored): ${String((reason as Error)?.message ?? reason).slice(0, 200)}`);
  });
  process.on("uncaughtException", (err) => {
    log(`[swipedeck-mcp] uncaught exception (ignored): ${String(err?.message ?? err).slice(0, 200)}`);
  });

  const pending = new Set<Promise<void>>();
  let closing = false;

  /** The client is gone: let quick calls finish, stop every remaining wait, write out the answers, then exit. */
  async function shutdown(): Promise<void> {
    if (closing) return;
    closing = true;
    clearInterval(clientCheck);
    const all = Promise.allSettled([...pending]);
    await Promise.race([all, Bun.sleep(SHUTDOWN_GRACE_MS)]);
    handler.abortAll();
    await Promise.race([all, Bun.sleep(SHUTDOWN_LIMIT_MS - SHUTDOWN_GRACE_MS)]);
    await drained();
    process.exit(0);
  }

  // A killed client normally ends stdin; this covers one that only stopped reading stdout. A gone parent is
  // no sign by itself: a launcher may exit first and leave the client connected. Not on Windows, where the
  // reader of a pipe can take an empty write for its end.
  const clientCheck =
    process.platform === "win32"
      ? undefined
      : setInterval(() => {
          if (stdoutGone()) lost();
        }, CLIENT_CHECK_MS);
  /** Nobody can read stdout any more. */
  function lost(): void {
    outGone = true;
    onWritten?.();
    void shutdown();
  }
  process.stdout.on("error", lost);

  let buffer = "";
  let skipping = false;
  const decoder = new TextDecoder();

  function onLine(rawLine: string): void {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line.trim()) return;
    // Requests run concurrently: a long ask_owner wait never blocks ping, tools/list or cancellation.
    const p = handler
      .handleLine(line)
      .then((out) => {
        for (const r of out) send(r);
      })
      .catch((e) => log(`[swipedeck-mcp] ${(e as Error).message}`))
      .finally(() => {
        pending.delete(p);
      });
    pending.add(p);
  }

  process.stdin.on("data", (chunk: Buffer | string) => {
    if (closing) return;
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (skipping) skipping = false;
      else onLine(line);
    }
    if (buffer.length > LINE_MAX) {
      if (!skipping) send({ jsonrpc: "2.0", id: null, error: { code: INVALID_REQUEST, message: `message too long (over ${LINE_MAX} characters without a newline)` } });
      skipping = true;
      buffer = "";
    }
  });

  process.stdin.on("end", () => {
    buffer += decoder.decode();
    if (!closing && !skipping && buffer.trim()) onLine(buffer);
    buffer = "";
    void shutdown();
  });
  process.stdin.on("error", () => void shutdown());

  log(`[swipedeck-mcp] ready (SWIPEDECK_URL=${process.env.SWIPEDECK_URL?.trim() || "http://127.0.0.1:4177"})`);
}
