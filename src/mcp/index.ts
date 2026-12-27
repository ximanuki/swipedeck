#!/usr/bin/env bun
// SwipeDuck MCP server over stdio. The bridge itself lives in ./stdio.ts (shared with `swipeduck mcp`).
// Run: `bun run mcp`, `swipeduck mcp`, or `bun /path/to/swipeduck/src/mcp/index.ts` from an MCP client config.
// Streamable HTTP clients can use `http://127.0.0.1:4177/mcp` on the server instead (Bearer inbox token).

import { runStdioMcp } from "./stdio";

import { startupConfig } from "../server/config-env";

if (import.meta.main) {
  startupConfig();
  runStdioMcp();
}
