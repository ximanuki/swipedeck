// SWIPEDECK MCP server over stdio (newline-delimited JSON-RPC 2.0).
//   stdout: JSON-RPC messages only. Every diagnostic goes to stderr.
//
//   SWIPEDECK_URL               SWIPEDECK server (default http://127.0.0.1:4177; http/https only)
//   SWIPEDECK_INBOX_TOKEN       inbox Bearer token, or
//   SWIPEDECK_INBOX_TOKEN_FILE  file holding it (default <SWIPEDECK_DATA_DIR or ~/.swipedeck>/inbox-token)
//   SWIPEDECK_AGENT_NAME        default `agent` label for ask_owner
//
// Entry points: `bun src/mcp/index.ts`, `bun run mcp`, or `swipedeck mcp` (src/cli.ts).

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import pkg from "../../package.json";
import { createMcpHandler } from "./protocol";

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
 * After stdin closes, quick calls (one local HTTP round trip) get this long to answer before every
 * remaining call (a long ask_owner wait) is aborted. The client is shutting down, so it stays short.
 */
const SHUTDOWN_GRACE_MS = 1000;

/** Runs the stdio bridge until stdin closes, then exits the process. */
export function runStdioMcp(): void {
  const log = (m: string): void => {
    process.stderr.write(`${m}\n`);
  };
  const send = (msg: unknown): void => {
    process.stdout.write(JSON.stringify(msg) + "\n");
  };
  const handler = createMcpHandler({
    baseUrl: process.env.SWIPEDECK_URL?.trim() || "http://127.0.0.1:4177",
    readToken: () => readToken(),
    agentName: process.env.SWIPEDECK_AGENT_NAME?.trim() || undefined,
    version: (pkg as { version?: string }).version ?? "0.0.0",
    notify: send,
    log,
  });

  const pending = new Set<Promise<void>>();
  let buffer = "";
  const decoder = new TextDecoder();

  function onLine(line: string): void {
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
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      onLine(line);
    }
  });

  process.stdin.on("end", async () => {
    if (buffer.trim()) onLine(buffer);
    buffer = "";
    const all = Promise.allSettled([...pending]);
    const grace = new Promise<void>((r) => setTimeout(r, SHUTDOWN_GRACE_MS));
    await Promise.race([all, grace]);
    // The client is gone: stop every remaining wait, let the aborted calls unwind, then exit.
    handler.abortAll();
    await Promise.allSettled([...pending]);
    process.exit(0);
  });

  log(`[swipedeck-mcp] ready (SWIPEDECK_URL=${process.env.SWIPEDECK_URL?.trim() || "http://127.0.0.1:4177"})`);
}
