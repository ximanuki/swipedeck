import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const read = (file: string) => readFileSync(join(root, file), "utf8");

// Discover standalone suites and helpers too. The package script is intentionally only a subset.
const scripts = new Bun.Glob("{tests,scripts}/**/*.{ts,tsx,js,mjs,cjs}");
const screens = [...scripts.scanSync({ cwd: root })].filter(file =>
  file.startsWith("tests/e2e/") || file === "tests/run-e2e.ts" || file === "tests/fixtures/fake-orca.ts" || /from ["']playwright(?:-core)?["']/.test(read(file)),
);

test("standalone screen suites are included", () => {
  for (const name of ["round5-pdf-ux", "u13-action-layer", "ui-redesign"]) {
    expect(screens).toContain(`tests/e2e/${name}.e2e.ts`);
  }
});

for (const file of screens) {
  const source = read(file).replace(/^\s*\/\/.*$/gm, "").trim();
  if (file === "tests/run-e2e.ts" || file.includes(".e2e.") || /\.launch\(|\bstartServer\(|(?:process|Bun)\.env\b/.test(source)) {
    test(`${file} isolates before any other import or statement`, () => {
      const helper = relative(join(root, dirname(file)), join(root, "tests/isolate-data-dir")).replaceAll("\\", "/");
      expect(source).toStartWith(`import "${helper.startsWith(".") ? helper : "./" + helper}";`);
    });
  }

  test(`${file} avoids owner files and launch services`, () => {
    // Literal examples displayed in Markdown and the MCP help panel are not commands or paths.
    const code = source.replace("`launchctl kickstart`", "").replace("<TOKEN_FROM_~/.swipedeck/inbox-token>", "");
    expect(code.replace('join(ROOT, ".swipedeck", "screenshots")', "")).not.toMatch(/["']\.swipedeck["']/);
    expect(code).not.toMatch(/launchctl|LaunchAgents|\.plist\b|~\/\.swipedeck|\/Users\/[^/]+\/\.swipedeck/i);
    expect(code).not.toMatch(/(?:process|Bun)\.env(?:\.|\[["'])(?:HOME|ORCA_\w+|SWIPEDECK_(?:PORT|URL|HOST|PUBLIC_URL|CONFIG_ENV))\b(?!\s*=[^=])/);
  });

  test(`${file} uses isolated origins and ephemeral ports`, () => {
    // A QR display assertion and an overflowing code sample, never navigation targets.
    const code = source
      .replace('publicUrl: "https://swipedeck-demo.tail-example.ts.net:7443"', "")
      .replace('=== "https://swipedeck-demo.tail-example.ts.net:7443"', "")
      .replace("curl -sS http://127.0.0.1:3000/api/state", "");
    expect(code).not.toMatch(/:(?:417[789]|7443)\b|(?:localhost|127\.0\.0\.1|\[::1\]):[1-9]\d*|\bport\s*:\s*[1-9]/);
    for (const call of code.split(/\bstartServer\s*\(/).slice(1)) {
      const options = call.split("}")[0]!;
      const spread = /^\s*\{\s*\.\.\.(\w+)/.exec(options);
      const defaults = spread && code.split(`const ${spread[1]} = {`)[1]?.split("}")[0];
      expect(defaults || options).toMatch(/\bport:\s*0\b/);
    }
    if (code.includes("startPreview(")) expect(code).not.toMatch(/startPreview\((?!0\))/);
    for (const options of code.matchAll(/demoShareOptions:\s*\{([^}]+)\}/g)) expect(options[1]).toContain("loopbackOnly: true");
  });
}

test("the preview desk defaults to a loopback listener with an OS-assigned port", () => {
  expect(read("scripts/codex-desk.ts")).toContain('port: opts.port ?? 0, host: "127.0.0.1"');
});

test("unit tests preload isolation before importing application code", () => {
  expect(Bun.TOML.parse(read("bunfig.toml"))).toMatchObject({ test: { preload: ["./tests/setup.ts"] } });
  expect(read("tests/setup.ts").split("\n").find(line => line.startsWith("import "))).toBe('import "./isolate-data-dir";');
});

function probe(...args: string[]) {
  const poison = join(process.env.HOME!, "inherited");
  const child = Bun.spawnSync([process.execPath, "-e", `
    import "./tests/isolate-data-dir";
    import { homedir } from "node:os";
    import { resolveDataDir } from "./src/server/security";
    import { statSync } from "node:fs";
    const data = resolveDataDir();
    console.log(JSON.stringify({ home: process.env.HOME, os: homedir(), cjs: require("os").homedir(),
      data, chrome: process.env.SWIPEDECK_CHROME, shots: process.env.SWIPEDECK_SHOTS, isDir: statSync(data).isDirectory(), bin: process.env.SWIPEDECK_ORCA_BIN,
      keys: Object.keys(process.env).filter(k => /^(SWIPEDECK_|ORCA_|FAKE_ORCA_|CODEX_|PANEL_)/.test(k)).sort() }));
  `, "--", "probe", ...args], { cwd: root, env: {
    PATH: process.env.PATH, HOME: poison, SWIPEDECK_DATA_DIR: poison, SWIPEDECK_ORCA_BIN: poison,
    SWIPEDECK_URL: "http://127.0.0.1:4177", SWIPEDECK_NOTIFY_SETTINGS_PATH: poison, SWIPEDECK_UNKNOWN: "1",
    ORCA_CLI_COMMAND: poison, FAKE_ORCA_LOG: poison, CODEX_THREAD_ID: "test", SWIPEDECK_REPORT: "1", SWIPEDECK_CHROME: "/usr/bin/false", PANEL_ONLY: "none",
  } });
  expect(child.exitCode, child.stderr.toString()).toBe(0);
  return JSON.parse(child.stdout.toString());
}

test("the test home replaces Bun's cached home and is removed on exit", () => {
  const p = probe();
  expect(p.home).toContain("swipedeck-test-home-");
  expect(p.os).toBe(p.home);
  expect(p.cjs).toBe(p.home);
  expect(existsSync(p.home)).toBe(false);
});

test("data and the disabled Orca path belong to the synthetic home", () => {
  const p = probe();
  expect(p.isDir).toBe(true);
  expect(p.data).toBe(join(p.home, "data"));
  expect(p.bin).toBe(join(p.home, "no-orca"));
});

test("inherited application settings, hooks and test filters are discarded, including unknown keys", () => {
  expect(probe().keys).toEqual(["SWIPEDECK_DATA_DIR", "SWIPEDECK_ORCA_BIN"]);
});

test("explicit screenshot options still work", () => {
  expect(probe("--SWIPEDECK_SHOTS=0").shots).toBe("0");
});

test("application settings cannot be supplied as test options", () => {
  expect(probe("--SWIPEDECK_URL=http://localhost:4177").keys).not.toContain("SWIPEDECK_URL");
});

test("the host cannot select a browser", () => {
  expect(probe().chrome).toBeUndefined();
});

test("the explicit Chrome path survives isolation", () => {
  expect(probe("--SWIPEDECK_CHROME=/usr/bin/false").chrome).toBe("/usr/bin/false");
});

const chromeFlag = "--SWIPEDECK_CHROME=/usr/bin/false";

// Intercept only the child process boundary. No browser, build or server runs in this probe.
function launches(entry: string, failAt = 0) {
  const child = Bun.spawnSync([process.execPath, "-e", `
    let count = 0;
    Bun.spawn = ([bin, ...args]) => {
      console.log(JSON.stringify(args));
      return { exited: Promise.resolve(++count === ${failAt} ? 23 : 0) };
    };
    ${entry}
  `, "--", "probe", chromeFlag, "--SWIPEDECK_ONLY=two words"], { cwd: root });
  const commands = child.stdout.toString().trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as string[]);
  return { commands, code: child.exitCode, err: child.stderr.toString() };
}

const runner = 'await import("./tests/run-e2e.ts")';

test("test:e2e builds first and forwards explicit arguments to every suite", () => {
  expect(JSON.parse(read("package.json")).scripts["test:e2e"]).toBe("bun tests/run-e2e.ts");
  const { commands, code, err } = launches(runner);
  expect(code, err).toBe(0);
  expect(commands.shift()).toEqual(["run", "build"]);
  expect(commands).toHaveLength(67);
  for (const name of ["android-deck", "android-update", "clarify-sheet", "demo-share-tab-hide", "dock-hit-area", "mobile-touch", "unread-dot-cost", "chat-feed-reuse", "chat-reactions", "font-cache", "hidden-rest", "poll-reuse", "quick-replies-selector", "voice-role-fit"])
    expect(commands.map(args => args[0])).toContain(`tests/e2e/${name}.e2e.ts`);
  expect(commands.map(args => args[0])).toContain("tests/e2e/android-notify-settings.e2e.ts");
  expect(new Set(commands.map(args => args[0])).size).toBe(commands.length);
  for (const args of commands) {
    expect(screens).toContain(args[0]!);
    expect(args.slice(-2)).toEqual([chromeFlag, "--SWIPEDECK_ONLY=two words"]);
  }
});

test("test:e2e stops at the first nonzero exit and preserves its status", () => {
  const { commands, code } = launches(runner, 3);
  expect(code).toBe(23);
  expect(commands.map(args => args[0])).toEqual(["run", "tests/e2e/question-gate.e2e.ts", "tests/e2e/option-compare.e2e.ts"]);
});

test("v2-features passes explicit arguments to both follow-up suites in order", () => {
  const { commands, code, err } = launches('await (await import("./tests/e2e/v2-features.e2e.ts")).runTargetLock()');
  expect(code, err).toBe(0);
  expect(commands).toEqual(["target-lock", "scotoma-fixes"].map(name =>
    ["--preload", join(root, "tests/fixtures/exit-with-parent.ts"), join(root, "tests/e2e", name + ".e2e.ts"), chromeFlag, "--SWIPEDECK_ONLY=two words"]));
});

for (const [signal, status] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
  test(`${signal} removes only the home created by this process`, () => {
    const child = Bun.spawnSync([process.execPath, "-e", `
      import "./tests/isolate-data-dir";
      console.log(process.env.HOME);
      process.kill(process.pid, "${signal}");
      setTimeout(() => process.exit(1), 1000);
    `], { cwd: root });
    const home = child.stdout.toString().trim();
    expect(child.exitCode, child.stderr.toString()).toBe(status);
    expect(home).toContain("swipedeck-test-home-");
    expect(existsSync(home)).toBe(false);
    expect(existsSync(process.env.HOME!)).toBe(true);
  });
}
