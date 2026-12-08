// Pure helpers for the Settings in-app MCP connection guide (zero DOM or Node dependencies).
// Never reads or returns a real token — always uses MCP_TOKEN_PLACEHOLDER.

export const MCP_TOKEN_PLACEHOLDER = "<TOKEN_FROM_~/.swipedeck/inbox-token>";
export const MCP_DOCTOR_CMD = "bun src/cli.ts doctor";
export const MCP_TOKEN_PRINT_CMD = "bun src/cli.ts token --print";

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
