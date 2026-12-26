import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const read = (file: string) => readFileSync(join(root, file), "utf8");

// Discover standalone suites and helpers too. The package script is intentionally only a subset.
const scripts = new Bun.Glob("{tests,scripts}/**/*.{ts,tsx,js,mjs,cjs}");
const screens = [...scripts.scanSync({ cwd: root })].filter(file =>
  file.startsWith("tests/e2e/") || file === "tests/fixtures/fake-orca.ts" || /from ["']playwright(?:-core)?["']/.test(read(file)),
);

test("standalone screen suites are included", () => {
  for (const name of ["round5-pdf-ux", "u13-action-layer", "ui-redesign"]) {
    expect(screens).toContain(`tests/e2e/${name}.e2e.ts`);
  }
});

for (const file of screens) {
  const source = read(file).replace(/^\s*\/\/.*$/gm, "").trim();
  if (file.includes(".e2e.") || /\.launch\(|\bstartServer\(|(?:process|Bun)\.env\b/.test(source)) {
    test(`${file} isolates before any other import or statement`, () => {
      const helper = relative(join(root, dirname(file)), join(root, "tests/isolate-data-dir")).replaceAll("\\", "/");
      expect(source).toStartWith(`import "${helper}";`);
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
      data, shots: process.env.SWIPEDECK_SHOTS, isDir: statSync(data).isDirectory(), bin: process.env.SWIPEDECK_ORCA_BIN,
      keys: Object.keys(process.env).filter(k => /^(SWIPEDECK_|ORCA_|FAKE_ORCA_|CODEX_|PANEL_)/.test(k)).sort() }));
  `, "--", "probe", ...args], { cwd: root, env: {
    PATH: process.env.PATH, HOME: poison, SWIPEDECK_DATA_DIR: poison, SWIPEDECK_ORCA_BIN: poison,
    SWIPEDECK_URL: "http://127.0.0.1:4177", SWIPEDECK_NOTIFY_SETTINGS_PATH: poison, SWIPEDECK_UNKNOWN: "1",
    ORCA_CLI_COMMAND: poison, FAKE_ORCA_LOG: poison, CODEX_THREAD_ID: "test", SWIPEDECK_REPORT: "1", PANEL_ONLY: "none",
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
