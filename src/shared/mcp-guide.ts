// Pure helpers for the Settings in-app MCP connection guide (zero DOM or Node dependencies).
// Never reads or returns a real token — always uses MCP_TOKEN_PLACEHOLDER.

export const MCP_TOKEN_PLACEHOLDER = "<TOKEN_FROM_SWIPEDUCK_DATA_DIR/inbox-token>";
export const MCP_DOCTOR_CMD = "bun src/cli.ts doctor";
export const MCP_TOKEN_PRINT_CMD = "bun src/cli.ts token --print";
export const CLAUDE_HOOK_CMD = "bun src/cli.ts hook claude --timeout 120 --on-timeout ask";

/** Builds `${origin}/mcp`, safely stripping trailing slashes. */
export function buildMcpEndpoint(origin: string): string {
  const clean = origin.trim().replace(/\/+$/, "");
  return `${clean}/mcp`;
}

/** Builds a clean Streamable HTTP MCP JSON snippet with the token placeholder. */
export function buildHttpMcpSnippet(origin: string): string {
  return JSON.stringify(
    {
      url: buildMcpEndpoint(origin),
      headers: {
        Authorization: `Bearer ${MCP_TOKEN_PLACEHOLDER}`,
      },
    },
    null,
    2,
  );
}

/** Builds a compact, token-free Claude Code execution-approval hook snippet for `~/.claude/settings.json`. */
export function buildClaudeHookSettingsSnippet(): string {
  return JSON.stringify(
    {
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash|Write|Edit",
            hooks: [
              {
                type: "command",
                command: CLAUDE_HOOK_CMD,
                timeout: 130,
              },
            ],
          },
        ],
      },
    },
    null,
    2,
  );
}
