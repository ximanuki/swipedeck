// Unit tests for macOS LaunchAgent service manager (`swipedeck service`).
// Uses fully injected FS / exec / fetch / platform / uid mocks — never touches real ~/Library/LaunchAgents or launchctl.
import { describe, expect, test } from "bun:test";
import {
  buildLaunchAgentPlist,
  DEFAULT_SERVICE_LABEL,
  ORCA_APP_BIN_DIR,
  resolveServicePaths,
  runService,
  type ServiceFs,
  type ServiceRunResult,
} from "../../src/cli/service";

function createMemoryFs() {
  const files = new Map<string, { data: string; mode: number }>();
  const dirs = new Map<string, number>();
  const ops: string[] = [];
  const fs: ServiceFs = {
    existsSync: (p) => files.has(p) || dirs.has(p),
    mkdirSync: (p, opts) => {
      dirs.set(p, opts?.mode ?? 0o755);
      ops.push(`mkdir:${p}:${(opts?.mode ?? 0o755).toString(8)}`);
    },
    writeFileSync: (p, data, opts) => {
      files.set(p, { data, mode: opts?.mode ?? 0o644 });
      ops.push(`write:${p}:${(opts?.mode ?? 0o644).toString(8)}`);
    },
    chmodSync: (p, mode) => {
      if (files.has(p)) files.get(p)!.mode = mode;
      if (dirs.has(p)) dirs.set(p, mode);
      ops.push(`chmod:${p}:${mode.toString(8)}`);
    },
    rmSync: (p) => {
      files.delete(p);
      ops.push(`rm:${p}`);
    },
    statSync: (p) => ({ size: files.get(p)?.data.length ?? 0, mtimeMs: 1_700_000_000_000 }),
  };
  return { fs, files, dirs, ops };
}

const SECRET_TOKEN = "service-secret-token-never-in-plist-".padEnd(48, "Z");

describe("swipedeck service (macOS LaunchAgent)", () => {
  test("buildLaunchAgentPlist includes required keys, Orca + Bun PATH, logs, and zero secrets", () => {
    const paths = resolveServicePaths({
      label: DEFAULT_SERVICE_LABEL,
      home: "/Users/example",
      uid: 501,
      root: "/opt/swipedeck",
      bunPath: "/opt/bun/bin/bun",
      env: { SWIPEDECK_INBOX_TOKEN: SECRET_TOKEN },
    });
    const plist = buildLaunchAgentPlist(paths, "/Users/example");
    expect(plist).toContain(`<string>${DEFAULT_SERVICE_LABEL}</string>`);
    expect(plist).toContain("<string>/opt/bun/bin/bun</string>");
    expect(plist).toContain("<string>/opt/swipedeck/src/cli.ts</string>");
    expect(plist).toContain("<string>start</string>");
    expect(plist).toContain("<key>WorkingDirectory</key>");
    expect(plist).toContain("<string>/opt/swipedeck</string>");
    expect(plist).toContain("<key>RunAtLoad</key>\n  <true/>");
    expect(plist).toContain("<key>KeepAlive</key>\n  <true/>");
    expect(plist).toContain("<key>ThrottleInterval</key>\n  <integer>5</integer>");
    expect(plist).toContain(ORCA_APP_BIN_DIR);
    expect(plist).toContain("/opt/bun/bin");
    expect(plist).toContain("/Users/example/.swipeduck/logs/swipeduck.out.log");
    expect(plist).toContain("/Users/example/.swipeduck/logs/swipeduck.err.log");
    expect(plist).not.toContain(SECRET_TOKEN);
    expect(plist).not.toContain("SWIPEDECK_INBOX_TOKEN");
  });

  test("non-macOS prints systemd / Docker guidance and exits non-zero without touching FS or exec", async () => {
    const mem = createMemoryFs();
    const calls: string[][] = [];
    const out: string[] = [];
    const err: string[] = [];

    const code = await runService("install", {}, {
      platform: "linux",
      fs: mem.fs,
      exec: async (argv) => {
        calls.push(argv);
        return { code: 0, stdout: "", stderr: "" };
      },
      out: (l) => out.push(l),
      err: (l) => err.push(l),
    });

    expect(code).toBe(1);
    expect(err.join("\n")).toContain("systemd");
    expect(err.join("\n")).toContain("Docker");
    expect(mem.ops).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("install --dry-run prints target paths and plist without writing files or running launchctl", async () => {
    const mem = createMemoryFs();
    const calls: string[][] = [];
    const out: string[] = [];
    const err: string[] = [];

    const code = await runService("install", { "dry-run": true }, {
      platform: "darwin",
      home: "/Users/example",
      uid: 501,
      root: "/opt/swipedeck",
      bunPath: "/opt/bun/bin/bun",
      env: { SWIPEDECK_INBOX_TOKEN: SECRET_TOKEN },
      fs: mem.fs,
      exec: async (argv) => {
        if (argv[1] === "print") return { code: 113, stdout: "", stderr: "not loaded" };
        calls.push(argv);
        return { code: 0, stdout: "", stderr: "" };
      },
      out: (l) => out.push(l),
      err: (l) => err.push(l),
    });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(mem.ops).toEqual([]);
    expect(calls).toEqual([]);
    const text = out.join("\n");
    expect(text).toContain("[dry-run]");
    expect(text).toContain("/Users/example/Library/LaunchAgents/com.ximanuki.swipeduck.plist");
    expect(text).toContain("<plist version=\"1.0\">");
    expect(text).not.toContain(SECRET_TOKEN);
  });

  test("install creates 0700 logs dir, writes 0600 plist, lints with plutil, and runs bootout + bootstrap", async () => {
    const mem = createMemoryFs();
    const calls: string[][] = [];
    const out: string[] = [];
    const err: string[] = [];

    const code = await runService("install", { label: "com.example.swipedeck.dev" }, {
      platform: "darwin",
      home: "/Users/example",
      uid: 502,
      root: "/opt/swipedeck",
      bunPath: "/opt/bun/bin/bun",
      env: { SWIPEDECK_INBOX_TOKEN: SECRET_TOKEN },
      fs: mem.fs,
      exec: async (argv): Promise<ServiceRunResult> => {
        if (argv[1] === "print") return { code: 113, stdout: "", stderr: "not loaded" };
        calls.push(argv);
        // Simulate bootout returning non-zero when service wasn't loaded yet
        if (argv[0] === "launchctl" && argv[1] === "bootout") return { code: 3, stdout: "", stderr: "No such process" };
        return { code: 0, stdout: "OK", stderr: "" };
      },
      out: (l) => out.push(l),
      err: (l) => err.push(l),
    });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    const plistPath = "/Users/example/Library/LaunchAgents/com.example.swipedeck.dev.plist";
    expect(mem.dirs.get("/Users/example/.swipeduck/logs")).toBe(0o700);
    expect(mem.files.get(plistPath)?.mode).toBe(0o600);
    expect(mem.files.get(plistPath)?.data).not.toContain(SECRET_TOKEN);
    expect(calls).toEqual([
      ["plutil", "-lint", plistPath],
      ["launchctl", "bootout", "gui/502/com.example.swipedeck.dev"],
      ["launchctl", "bootstrap", "gui/502", plistPath],
    ]);
  });

  test("install stops if plutil -lint fails and does not bootstrap", async () => {
    const mem = createMemoryFs();
    const calls: string[][] = [];
    const err: string[] = [];

    const code = await runService("install", {}, {
      platform: "darwin",
      home: "/Users/example",
      uid: 501,
      root: "/opt/swipedeck",
      bunPath: "/opt/bun/bin/bun",
      fs: mem.fs,
      exec: async (argv) => {
        if (argv[1] === "print") return { code: 113, stdout: "", stderr: "not loaded" };
        calls.push(argv);
        return { code: 1, stdout: "", stderr: "malformed xml" };
      },
      out: () => {},
      err: (l) => err.push(l),
    });

    expect(code).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toBe("plutil");
    expect(err.join("\n")).toContain("plutil -lint failed");
  });

  test("uninstall runs bootout and removes plist; restart runs kickstart -k", async () => {
    const mem = createMemoryFs();
    const plistPath = "/Users/example/Library/LaunchAgents/com.ximanuki.swipedeck.plist";
    mem.files.set(plistPath, { data: "<plist/>", mode: 0o600 });
    const calls: string[][] = [];
    const out: string[] = [];

    const uCode = await runService("uninstall", {}, {
      platform: "darwin",
      home: "/Users/example",
      uid: 501,
      root: "/opt/swipedeck",
      bunPath: "/opt/bun/bin/bun",
      fs: mem.fs,
      exec: async (argv) => {
        if (argv[1] === "print") return { code: argv[2]!.endsWith("swipedeck") ? 0 : 113, stdout: "", stderr: "" };
        calls.push(argv);
        return { code: 0, stdout: "", stderr: "" };
      },
      out: (l) => out.push(l),
      err: () => {},
    });

    expect(uCode).toBe(0);
    expect(mem.files.has(plistPath)).toBe(false);
    expect(calls).toEqual([["launchctl", "bootout", "gui/501/com.ximanuki.swipedeck"]]);

    calls.length = 0;
    const rCode = await runService("restart", { label: "com.ximanuki.swipedeck" }, {
      platform: "darwin",
      home: "/Users/example",
      uid: 501,
      root: "/opt/swipedeck",
      bunPath: "/opt/bun/bin/bun",
      fs: mem.fs,
      exec: async (argv) => {
        calls.push(argv);
        return { code: 0, stdout: "", stderr: "" };
      },
      out: (l) => out.push(l),
      err: () => {},
    });
    expect(rCode).toBe(0);
    expect(calls).toEqual([["launchctl", "kickstart", "-k", "gui/501/com.ximanuki.swipedeck"]]);
  });

  test("status reports launchctl state, /api/health, and log paths", async () => {
    const mem = createMemoryFs();
    const plistPath = "/Users/example/Library/LaunchAgents/com.ximanuki.swipedeck.plist";
    mem.files.set(plistPath, { data: "<plist/>", mode: 0o600 });
    mem.files.set("/Users/example/.swipeduck/logs/swipedeck.out.log", { data: "listening\n", mode: 0o600 });

    const out: string[] = [];
    const code = await runService("status", {}, {
      platform: "darwin",
      home: "/Users/example",
      uid: 501,
      root: "/opt/swipedeck",
      bunPath: "/opt/bun/bin/bun",
      env: {},
      fs: mem.fs,
      exec: async (args) => ({ code: args[2]!.endsWith("swipedeck") ? 0 : 113, stdout: "state = running\npid = 43210\n", stderr: "" }),
      fetch: async () => Response.json({ ok: true, version: "0.1.0", inboxPending: 3 }),
      out: (l) => out.push(l),
      err: () => {},
    });

    expect(code).toBe(0);
    const text = out.join("\n");
    expect(text).toContain("loaded (state=running) (pid=43210)");
    expect(text).toContain("up (version 0.1.0, 3 pending)");
    expect(text).toContain("swipedeck.out.log (exists)");
    expect(text).toContain("swipedeck.err.log (not created yet)");
  });

  test("rejects unsafe --label values", async () => {
    const err: string[] = [];
    const code = await runService("install", { label: "../evil" }, {
      platform: "darwin",
      out: () => {},
      err: (l) => err.push(l),
    });
    expect(code).toBe(2);
    expect(err.join("\n")).toContain("invalid --label");
  });
});

test("legacy discovery refuses duplicate installs and contradictory registrations before any mutation", async () => {
  for (const [action, files, loaded] of [
    ["install", ["swipedeck"], ["swipedeck"]],
    ["install", [], ["swipedeck"]],
    ["restart", ["swipedeck", "swipeduck"], ["swipedeck", "swipeduck"]],
    ["uninstall", ["swipedeck"], ["swipeduck"]],
  ] as [string, string[], string[]][]) {
    const mem = createMemoryFs();
    for (const name of files) mem.files.set("/Users/example/Library/LaunchAgents/com.ximanuki." + name + ".plist", { data: "<plist/>", mode: 0o600 });
    const result = await runService(action, {}, {
      platform: "darwin", fs: mem.fs, home: "/Users/example", env: {},
      exec: async argv => {
        expect(argv[1]).toBe("print");
        return { code: loaded.some(name => argv[2]!.endsWith(name)) ? 0 : 113, stdout: "", stderr: "" };
      },
      err: () => {},
    });
    expect(result).toBe(1);
    expect(mem.ops).toEqual([]);
  }
});
