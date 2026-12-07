#!/usr/bin/env bun
// SWIPEDECK MCP server over stdio. The bridge itself lives in ./stdio.ts (shared with `swipedeck mcp`).
// Run: `bun run mcp`, `swipedeck mcp`, or `bun /path/to/swipedeck/src/mcp/index.ts` from an MCP client config.
// Streamable HTTP clients can use `http://127.0.0.1:4177/mcp` on the server instead (Bearer inbox token).

import { runStdioMcp } from "./stdio";

if (import.meta.main) runStdioMcp();
