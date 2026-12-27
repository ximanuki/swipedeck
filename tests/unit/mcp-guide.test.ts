import { describe, expect, test } from "bun:test";
import { TOKEN_PLACEHOLDER } from "../../src/cli";
import { buildClaudeHookSettingsSnippet, buildHttpMcpSnippet, buildMcpEndpoint, CLAUDE_HOOK_CMD, MCP_DOCTOR_CMD, MCP_TOKEN_PLACEHOLDER, MCP_TOKEN_PRINT_CMD } from "../../src/shared/mcp-guide";

describe("in-app MCP connection guide helpers", () => {
  test("buildMcpEndpoint constructs ${origin}/mcp and strips trailing slashes", () => {
    expect(buildMcpEndpoint("http://127.0.0.1:4177")).toBe("http://127.0.0.1:4177/mcp");
    expect(buildMcpEndpoint("https://example.ts.net/")).toBe("https://example.ts.net/mcp");
    expect(buildMcpEndpoint("  https://swipedeck.example.com///  ")).toBe("https://swipedeck.example.com/mcp");
  });

  test("CLI constants match expected setup commands and placeholder", () => {
    expect(MCP_DOCTOR_CMD).toBe("bun src/cli.ts doctor");
    expect(MCP_TOKEN_PRINT_CMD).toBe("bun src/cli.ts token --print");
    expect(MCP_TOKEN_PLACEHOLDER).toBe("<TOKEN_FROM_SWIPEDUCK_DATA_DIR/inbox-token>");
    expect(MCP_TOKEN_PLACEHOLDER).toBe(TOKEN_PLACEHOLDER);
  });

  test("buildHttpMcpSnippet returns valid JSON with placeholder auth header and zero secrets/personal hosts", () => {
    const raw = buildHttpMcpSnippet("https://demo.example.com/");
    const parsed = JSON.parse(raw) as { url?: string; headers?: { Authorization?: string } };
    expect(parsed).toEqual({
      url: "https://demo.example.com/mcp",
      headers: {
        Authorization: "Bearer <TOKEN_FROM_SWIPEDUCK_DATA_DIR/inbox-token>",
      },
    });
    expect(raw).not.toMatch(/\/Users\/|100\.\d+\.\d+\.\d+|\.ts\.net/);
    expect(raw).toContain(MCP_TOKEN_PLACEHOLDER);
  });

  test("buildClaudeHookSettingsSnippet returns valid token-free hook JSON", () => {
    const raw = buildClaudeHookSettingsSnippet();
    const parsed = JSON.parse(raw) as {
      hooks?: { PreToolUse?: Array<{ matcher?: string; hooks?: Array<{ type?: string; command?: string; timeout?: number }> }> };
    };
    const entry = parsed.hooks?.PreToolUse?.[0];
    expect(entry?.matcher).toBe("Bash|Write|Edit");
    expect(entry?.hooks?.[0]?.type).toBe("command");
    expect(entry?.hooks?.[0]?.command).toBe(CLAUDE_HOOK_CMD);
    expect(CLAUDE_HOOK_CMD).toContain("hook claude");
    expect(raw).not.toMatch(/Bearer|TOKEN|\/Users\/|100\.\d+\.\d+\.\d+|\.ts\.net/);
  });
});
