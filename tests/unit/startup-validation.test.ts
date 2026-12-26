import { expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { startupConfig } from "../../src/server/config-env";
import { resolveInboxToken } from "../../src/server/security";

// tests/setup.ts supplies a disposable home. Subprocesses inherit no real
// configuration or executables (in particular, never the host launchctl).
function fixture() {
  const home = mkdtempSync(join(homedir(), "startup-"));
  const data = join(home, ".swipeduck");
  const legacy = join(home, ".swipedeck");
  mkdirSync(data, { mode: 0o700 });
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: home, SWIPEDUCK_PORT: "1" };
  function cli(args: string[], event = "PreToolUse") {
    const input = { hook_event_name: event, tool_name: "Bash", tool_input: { command: "echo hello" } };
    const proc = Bun.spawnSync([process.execPath, "src/cli.ts", ...args], { env, stdin: Buffer.from(JSON.stringify(input)) });
    return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
  }
  return { home, data, legacy, env, cli };
}

const invalid = {
  "both directories": ({ legacy }) => mkdirSync(legacy, { mode: 0o700 }),
  "0664 config.env": ({ data }) => {
    const file = join(data, "config.env");
    writeFileSync(file, "SWIPEDUCK_AGENT_NAME=private-value\n");
    chmodSync(file, 0o664);
  },
  "0775 data directory": ({ data }) => chmodSync(data, 0o775),
  "empty legacy flag": ({ env }) => { env.SWIPEDECK_DISABLE_LEGACY_TOKEN = ""; },
} satisfies Record<string, (f: ReturnType<typeof fixture>) => void>;

for (const [name, setup] of Object.entries(invalid)) {
  test("hook claude denies on startup failure: " + name, () => {
    const f = fixture();
    setup(f);
    const result = f.cli(["hook", "claude", "--on-timeout", "deny"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out).hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(result.err).not.toContain("private-value");
  });

  test("doctor reports a startup FAIL and finishes the report: " + name, () => {
    const f = fixture();
    setup(f);
    const result = f.cli(["doctor"]);
    expect(result.code).toBe(1);
    expect(result.err).toBe("");
    expect(result.out).toMatch(/swipeduck doctor.*\n\nData directory\n  FAIL  startup: .+/);
    expect(result.out).toContain("MCP client config");
    expect(result.out).toContain("1 problem(s) found.");
    expect(result.out).not.toContain("private-value");
  });
}

test("ambiguous root: ask by default and explicitly, and preserve PermissionRequest format", () => {
  const f = fixture();
  invalid["both directories"](f);
  for (const args of [[], ["--on-timeout", "ask"]]) {
    const result = f.cli(["hook", "claude", ...args]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out).hookSpecificOutput.permissionDecision).toBe("ask");
  }
  const result = f.cli(["hook", "claude", "--on-timeout=deny"], "PermissionRequest");
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out).hookSpecificOutput.decision.behavior).toBe("deny");
});

test("hook exec returns 126 without spawning on startup failure", () => {
  const f = fixture();
  invalid["both directories"](f);
  const mark = join(f.home, "executed");
  const result = f.cli(["hook", "exec", "--", process.execPath, "-e", "await Bun.write(" + JSON.stringify(mark) + ", 'ran')"]);
  expect(result.code).toBe(126);
  expect(existsSync(mark)).toBe(false);
});

test("unsafe agent store: diagnostics and recovery give guidance without touching the target", () => {
  const { data, home, cli } = fixture();
  const target = join(home, "original");
  writeFileSync(target, "unchanged");
  symlinkSync(target, join(data, "agent-tokens.json"));
  for (const args of [["token"], ["token", "recovery", "--enable-legacy"]]) {
    const result = cli(args);
    expect(result.code).toBe(1);
    expect(result.err).toContain("Move the link away");
    expect(result.err).not.toContain("unchanged");
    expect(readFileSync(target, "utf8")).toBe("unchanged");
  }
});

test("recovery refuses an extra hard link without rewriting the agent store", () => {
  const { data, home, cli } = fixture();
  const target = join(home, "original");
  writeFileSync(target, "unchanged");
  linkSync(target, join(data, "agent-tokens.json"));
  const result = cli(["token", "recovery", "--enable-legacy"]);
  expect(result.code).toBe(1);
  expect(result.err).toContain("hard link");
  expect(statSync(target).nlink).toBe(2);
  expect(readFileSync(target, "utf8")).toBe("unchanged");
});

test.if(process.platform === "darwin")("service status and uninstall still find a legacy agent with both roots", () => {
  const f = fixture();
  invalid["both directories"](f);
  const plist = join(f.home, "Library", "LaunchAgents", "com.ximanuki.swipedeck.plist");
  mkdirSync(join(f.home, "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(plist, "<plist/>");
  writeFileSync(join(f.home, "launchctl"), `#!/bin/sh
echo "$@" >> "$HOME/calls"
case "$2" in
  */com.ximanuki.swipedeck) echo 'state = running'; exit 0 ;;
  *) exit 113 ;;
esac
`, { mode: 0o700 });
  const install = f.cli(["service", "install", "--dry-run"]);
  expect(install.code).toBe(1);
  expect(install.err.trim()).toMatch(/^swipeduck: Both data directories exist[^\n]+$/);
  const status = f.cli(["service", "status"]);
  expect(status.out).toContain("LaunchAgent: com.ximanuki.swipedeck");
  expect(status.out).toContain("loaded (state=running)");
  expect(status.out).toContain("logs:        unavailable");
  expect(status.err).toBe("");
  const uninstall = f.cli(["service", "uninstall"]);
  expect(uninstall.code).toBe(0);
  expect(uninstall.out).toContain("uninstalled LaunchAgent: com.ximanuki.swipedeck");
  expect(existsSync(plist)).toBe(false);
  expect(readFileSync(join(f.home, "calls"), "utf8")).toMatch(/bootout gui\/\d+\/com\.ximanuki\.swipedeck\n$/);
});

for (const prefix of ["SWIPEDECK_", "SWIPEDUCK_"]) {
  test(prefix + "lexicons and presets may use checkouts and linked folders, private state may not", () => {
    const { home, data } = fixture();
    const repo = join(home, "repo");
    const linked = join(home, "linked");
    mkdirSync(join(repo, ".git"), { recursive: true });
    symlinkSync(data, linked);
    for (const dir of [repo, linked]) {
      const env = { SWIPEDUCK_DATA_DIR: data };
      for (const [key, file] of [["LEXICON_PATH", "lexicon.md"], ["ACTION_PRESETS_PATH", "presets.json"]] as const) {
        const path = join(dir, file);
        writeFileSync(path, key === "LEXICON_PATH" ? "# Words" : "[]");
        expect(() => startupConfig({ ...env, [prefix + key]: path })).not.toThrow();
        expect(() => startupConfig({ ...env, [prefix + key]: path + "\0" })).toThrow("NUL");
      }
      for (const key of ["CONFIG_ENV", "INBOX_TOKEN_FILE", "AGENT_TOKENS_PATH", "INBOX_STORE", "QUESTION_GATE_STORE",
        "RAIL_PREFS_PATH", "NOTIFY_SETTINGS_PATH", "METRICS_PATH", "CLARIFY_CAPTURE_PATH"]) {
        expect(() => startupConfig({ ...env, [prefix + key]: join(dir, "state") })).toThrow(dir === repo ? "git work tree" : "symlink");
      }
    }
  });
}

test("mint creates one private link, refuses foreign links and never replaces an empty winner", () => {
  const { home, data } = fixture();
  const env = { SWIPEDUCK_DATA_DIR: data };
  const path = join(data, "inbox-token");
  writeFileSync(path, "");
  expect(() => resolveInboxToken({}, env)).toThrow("empty");
  expect(statSync(path).size).toBe(0);
  const fresh = join(data, "fresh");
  const other = { SWIPEDUCK_DATA_DIR: fresh };
  const minted = resolveInboxToken({}, other);
  expect(minted.created).toBe(true);
  expect(readdirSync(fresh)).toEqual(["inbox-token"]);
  expect(statSync(minted.path!).nlink).toBe(1);
  expect(statSync(minted.path!).mode & 0o777).toBe(0o600);
  expect(() => startupConfig(other)).not.toThrow();
  expect(resolveInboxToken({}, other).token === minted.token).toBe(true);
  linkSync(minted.path!, join(home, "foreign"));
  expect(() => startupConfig(other)).toThrow("hard link");
  expect(() => resolveInboxToken({}, other)).toThrow("hard link");
});
