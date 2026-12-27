// Wave 1: config.env loader, `swipedeck` CLI (doctor / token never leak the token), built-in agent icons.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildStartOptions, inspectToken, main, mcpSnippets, parseArgs, runDoctor, runToken, TOKEN_PLACEHOLDER } from "../../src/cli";
import { createApp } from "../../src/server/index";
import { AGENT_ICON_KEYS, agentIconKey, agentIconSvg, BotAvatars, FALLBACK_FONT_STACK, fallbackSvg, isSafeMascotSvg } from "../../src/server/bot-avatars";
import { loadConfigEnv, parseConfigEnv } from "../../src/server/config-env";

let dir: string;
const SECRET = "cli-secret-token-value-".padEnd(48, "Q");

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-cli-")));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("config.env", () => {
  test("parses comments, export, quotes and inline comments", () => {
    const text = [
      "# comment",
      "",
      "SWIPEDECK_PORT=4180",
      'export SWIPEDECK_AGENT_NAME="Claude Code" # trailing',
      "SWIPEDECK_ALLOWED_HOSTS='deck.example.com'",
      "SWIPEDECK_X=plain value # note",
      'SWIPEDECK_ESC="a\\nb\\"c"',
      "not a line",
      "1BAD=x",
      "=nokey",
    ].join("\n");
    expect(parseConfigEnv(text)).toEqual([
      ["SWIPEDECK_PORT", "4180"],
      ["SWIPEDECK_AGENT_NAME", "Claude Code"],
      ["SWIPEDECK_ALLOWED_HOSTS", "deck.example.com"],
      ["SWIPEDECK_X", "plain value"],
      ["SWIPEDECK_ESC", 'a\nb"c'],
    ]);
  });

  test("applies only unset SWIPEDECK_* keys; refuses symlinks; missing file is fine; never needs to print values", () => {
    const dd = join(dir, "cfg");
    mkdirSync(dd);
    writeFileSync(join(dd, "config.env"), "SWIPEDECK_PORT=4180\nSWIPEDECK_HOST=0.0.0.0\nPATH=/evil\nSWIPEDECK_INBOX_TOKEN=" + SECRET + "\n");
    const env: NodeJS.ProcessEnv = { SWIPEDECK_DATA_DIR: dd, SWIPEDECK_HOST: "127.0.0.1", PATH: "/usr/bin" };
    const r = loadConfigEnv(undefined, env);
    expect(r.loaded).toBe(true);
    expect(r.applied).toEqual(["SWIPEDECK_PORT", "SWIPEDECK_INBOX_TOKEN"]);
    expect(r.skipped).toEqual(["SWIPEDECK_HOST", "PATH"]);
    expect(env.SWIPEDECK_PORT).toBe("4180");
    expect(env.SWIPEDECK_HOST).toBe("127.0.0.1");
    expect(env.PATH).toBe("/usr/bin");
    expect(JSON.stringify(r)).not.toContain(SECRET);
    expect(loadConfigEnv(undefined, { SWIPEDECK_DATA_DIR: join(dir, "none") })).toMatchObject({ loaded: false, applied: [] });
    const link = join(dir, "cfg-link");
    mkdirSync(link);
    symlinkSync(join(dd, "config.env"), join(link, "config.env"));
    const sl = loadConfigEnv(undefined, { SWIPEDECK_DATA_DIR: link });
    expect(sl.loaded).toBe(false);
    expect(sl.error).toContain("symlink");
    expect(loadConfigEnv(undefined, { SWIPEDECK_CONFIG_ENV: "relative.env" }).error).toContain("absolute");
  });
});

describe("swipedeck CLI", () => {
  test("parseArgs and unknown commands", async () => {
    expect(parseArgs(["start", "--port", "5000", "--demo", "--host=0.0.0.0"])).toEqual({ command: "start", flags: { port: "5000", demo: true, host: "0.0.0.0" }, rest: [] });
    expect(parseArgs([]).command).toBe("help");
    const out: string[] = [];
    expect(await main(["bogus"], (l) => out.push(l))).toBe(2);
    expect(out.join("\n")).toContain("unknown command");
    expect(await main(["help"], (l) => out.push(l))).toBe(0);
  });

  test("token: status without the value; --print only on request", () => {
    const dd = join(dir, "tok");
    mkdirSync(dd, { mode: 0o700 });
    const env: NodeJS.ProcessEnv = { SWIPEDECK_DATA_DIR: dd };
    const out: string[] = [];
    expect(runToken({}, (l) => out.push(l), env)).toBe(1);
    expect(out.join("\n")).toContain("not created yet");
    writeFileSync(join(dd, "inbox-token"), SECRET + "\n", { mode: 0o600 });
    out.length = 0;
    expect(runToken({}, (l) => out.push(l), env)).toBe(0);
    expect(out.join("\n")).toContain("permissions 600");
    expect(out.join("\n")).not.toContain(SECRET);
    out.length = 0;
    expect(runToken({ print: true }, (l) => out.push(l), env)).toBe(0);
    expect(out).toContain(SECRET);
    chmodSync(join(dd, "inbox-token"), 0o644);
    expect(inspectToken(env)).toMatchObject({ exists: true, regular: true, mode: "644", modeOk: false });
    expect(inspectToken(env).problem).toContain("600");
    expect(inspectToken({ ...env, SWIPEDECK_INBOX_TOKEN: "short" })).toMatchObject({ source: "env", problem: expect.stringContaining("32") });

    // Directory path: --print refuses cleanly with exit code 1 and descriptive stderr (no EISDIR crash).
    const tokDir = join(dir, "tok-is-dir");
    mkdirSync(tokDir, { mode: 0o700 });
    const dirEnv: NodeJS.ProcessEnv = { ...env, SWIPEDECK_INBOX_TOKEN_FILE: tokDir };
    expect(inspectToken(dirEnv)).toMatchObject({ exists: true, regular: false, symlink: false, problem: expect.stringContaining("regular file") });
    out.length = 0;
    const errs: string[] = [];
    expect(runToken({ print: true }, (l) => out.push(l), dirEnv, (l) => errs.push(l))).toBe(1);
    expect(errs.join("\n")).toContain("regular file");
  });

  test("doctor reports every section and never prints the raw token (file or env)", async () => {
    const dd = join(dir, "doc");
    mkdirSync(dd, { mode: 0o700 });
    writeFileSync(join(dd, "inbox-token"), SECRET + "\n", { mode: 0o600 });
    writeFileSync(join(dd, "config.env"), `SWIPEDECK_INBOX_TOKEN=${SECRET}\nSWIPEDECK_PORT=4999\n`);
    const home = join(dir, "doc-home");
    mkdirSync(home);
    const seen: string[] = [];
    const fakeFetch = (async (url: string | URL | Request) => {
      seen.push(String(url));
      return Response.json({ ok: true, version: "0.1.0", providers: { orca: false, inbox: true }, inboxPending: 2 });
    }) as typeof fetch;
    for (const env of [{ SWIPEDECK_DATA_DIR: dd, SWIPEDECK_LEXICON_PATH: join(dd, "lexicon.md") }, { SWIPEDECK_DATA_DIR: dd, SWIPEDECK_INBOX_TOKEN: SECRET, SWIPEDECK_LEXICON_PATH: join(dd, "lexicon.md") }] as NodeJS.ProcessEnv[]) {
      const out: string[] = [];
      const code = await runDoctor((l) => out.push(l), { env, home, fetch: fakeFetch, root: join(dir, "no-build") });
      const text = out.join("\n");
      expect(text).not.toContain(SECRET);
      for (const h of ["Data directory", "config.env", "Inbox token", "Lexicon", "Build", "Server", "MCP client config"]) expect(text).toContain(h);
      expect(text).toContain("values not shown");
      expect(text).toContain("value not shown");
      expect(text).toContain("is up (version 0.1.0");
      expect(text).toContain(TOKEN_PLACEHOLDER);
      expect(text).toContain("public/dist/app.js missing");
      expect(code).toBe(1); // the missing build is a problem
    }
    expect(seen[0]).toBe("http://127.0.0.1:4177/api/health");
    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const out: string[] = [];
    await runDoctor((l) => out.push(l), { env: { SWIPEDECK_DATA_DIR: dd, SWIPEDECK_LEXICON_PATH: join(dd, "lexicon.md") }, home, fetch: down });
    expect(out.join("\n")).toContain("is not running");
  });

  test("MCP snippets cover Claude Code, Codex and Cursor (stdio + HTTP) with the placeholder only", () => {
    const s = mcpSnippets("/opt/swipedeck", "http://127.0.0.1:4177").join("\n");
    expect(s).toContain("claude mcp add swipeduck -- bun /opt/swipedeck/src/cli.ts mcp");
    expect(s).toContain("--transport http swipeduck http://127.0.0.1:4177/mcp");
    expect(s).toContain("[mcp_servers.swipeduck]");
    expect(s).toContain('"mcpServers"');
    expect(s).toContain(`Bearer ${TOKEN_PLACEHOLDER}`);
  });
});

describe("built-in agent icons and fallback font", () => {
  test("known agent names map to icons; others do not", () => {
    expect(agentIconKey("Claude")).toBe("claude");
    expect(agentIconKey("Anthropic")).toBe("claude");
    expect(agentIconKey("Claude Code")).toBe("claude-code");
    expect(agentIconKey("claude_code")).toBe("claude-code");
    expect(agentIconKey("ClaudeCode")).toBe("claude-code");
    expect(agentIconKey("Codex")).toBe("codex");
    expect(agentIconKey("OpenAI")).toBe("openai");
    expect(agentIconKey("Gemini CLI")).toBe("gemini");
    expect(agentIconKey("Grok Build")).toBe("grok-build");
    expect(agentIconKey("grok-build-tui")).toBe("grok-build");
    expect(agentIconKey("Cursor Agent")).toBe("grok-build");
    expect(agentIconKey("Grok Bot")).toBe("grok-bot");
    expect(agentIconKey("OpenClaw")).toBe("openclaw");
    expect(agentIconKey("Hermes")).toBe("hermes");
    expect(agentIconKey("OpenCode Go")).toBe("opencode");
    expect(agentIconKey("opencode2")).toBe("opencode");
    expect(agentIconKey("Antigravity")).toBe("antigravity");
    expect(agentIconKey("agy")).toBe("antigravity");
    expect(agentIconKey("Antigravity IDE")).toBe("antigravity");
    expect(agentIconKey("Grok Helper")).toBe("grok");
    expect(agentIconKey("xAI")).toBe("grok");
    expect(agentIconKey("Orca")).toBe("orca");
    expect(agentIconKey("GitHub Copilot")).toBe("copilot");
    expect(agentIconKey("Windsurf")).toBe("windsurf");
    expect(agentIconKey("Cline")).toBe("cline");
    expect(agentIconKey("Muse")).toBe("muse");
    expect(agentIconKey("Hark")).toBe("hark");
    expect(agentIconKey("Hark Pro")).toBe("hark");
    expect(agentIconKey("hark-pro")).toBe("hark");
    expect(agentIconKey("harkpro")).toBe("hark");
    expect(agentIconKey("Hark Agent")).toBe("hark");
    expect(agentIconKey("Devin")).toBe("devin");
    expect(agentIconKey("T3 Code")).toBe("t3-code");
    expect(agentIconKey("Conductor")).toBe("conductor");
    expect(agentIconKey("Zed")).toBe("zed");
    expect(agentIconKey("Amp")).toBe("amp");
    expect(agentIconKey("Factory")).toBe("factory");
    expect(agentIconKey("Droid")).toBe("factory");
    expect(agentIconKey("Kiro")).toBe("kiro");
    expect(agentIconKey("Goose")).toBe("goose");
    expect(agentIconKey("Claude Desktop")).toBe("claude");
    expect(agentIconKey("OpenAI Dots")).toBe("openai");
    expect(agentIconKey("Dots")).toBe("openai");
    for (const n of ["ReleaseBot", "Devin Johnson", "Copilot Studio", "Shark", "Harken", "Clark", "Herdr", "Aider", "Claude Duet", "Museum", "Muse-Music", "Hermes-Shipping", "T3-Deploy", "Factory-Reset", "Codexy", "Agent", "", "クロード"]) {
      expect(agentIconKey(n), n).toBeNull();
    }
    expect(AGENT_ICON_KEYS).toHaveLength(26);
    expect(AGENT_ICON_KEYS.slice(0, 2)).toEqual(["antigravity", "gemini"]);
    for (const k of AGENT_ICON_KEYS) {
      for (const theme of ["light", "dark"] as const) {
        const svg = agentIconSvg(k, theme)!;
        expect(svg).toStartWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">');
        // Same safety rules as Orca mascots (minus the CSS variable those carry).
        expect(isSafeMascotSvg(svg.replace("<rect", '<rect style="fill:var(--avatar-bg,#000)"'))).toBe(true);
      }
    }
  });

  test("lookup order: Orca bot look first, then the agent icon, then the initial tile", () => {
    const bots = join(dir, "bots");
    mkdirSync(join(bots, "claude"), { recursive: true });
    writeFileSync(join(bots, "claude", "bot.json"), JSON.stringify({ name: "Claude", avatar: "emoji:🐙", avatarColor: "#ffe3d8" }));
    mkdirSync(join(bots, "codex"), { recursive: true });
    writeFileSync(join(bots, "codex", "bot.json"), JSON.stringify({ name: "Codex" }));
    const a = new BotAvatars({ botsDir: bots, assetsDir: join(dir, "no-assets") });
    expect(a.info("Claude").avatarKind).toBe("emoji");
    expect(a.info("Codex").avatarKind).toBe("agent");
    expect(a.info("Cursor").avatarKind).toBe("agent");
    expect(a.info("Cursor").avatarColor).toBe("#141418");
    expect(a.info("ReleaseBot").avatarKind).toBe("fallback");
  });

  test("the initial tile uses the cross-platform font stack (attribute safe)", () => {
    expect(FALLBACK_FONT_STACK).toStartWith("system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans JP', 'Hiragino Sans', sans-serif");
    const svg = fallbackSvg("Zed");
    expect(svg).toContain(`font-family="${FALLBACK_FONT_STACK}"`);
    expect(svg).not.toContain("Hiragino Maru Gothic");
    expect(svg.match(/font-family="[^"]*"/)![0]).not.toContain('"Segoe');
  });

  test("swipedeck start --demo and demoMode isolate BotAvatars from local custom bot configs", () => {
    const bots = join(dir, "demo-isolation-bots");
    mkdirSync(join(bots, "claude"), { recursive: true });
    writeFileSync(join(bots, "claude", "bot.json"), JSON.stringify({ name: "Claude", avatar: "emoji:🐙", avatarColor: "#ffe3d8" }));
    const prevBotsDir = process.env.SWIPEDECK_ORCA_BOTS_DIR;
    process.env.SWIPEDECK_ORCA_BOTS_DIR = bots;
    try {
      const parsed = buildStartOptions({ demo: true });
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.opts.demoMode).toBe(true);
        expect(parsed.opts.botAvatars).toBeDefined();
        expect(parsed.opts.botAvatars!.info("Claude").avatarKind).toBe("agent");
      }
      const demoApp = createApp({ demoMode: true, log: () => {} });
      expect(demoApp.avatars.info("Claude").avatarKind).toBe("agent");
    } finally {
      if (prevBotsDir === undefined) delete process.env.SWIPEDECK_ORCA_BOTS_DIR;
      else process.env.SWIPEDECK_ORCA_BOTS_DIR = prevBotsDir;
    }
  });
});
