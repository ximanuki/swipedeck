import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, symlinkSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { ENV_SUFFIXES, resolveEnv } from "../../src/server/brand-env";
import { loadConfigEnv, startupConfig } from "../../src/server/config-env";
import pkg from "../../package.json";

test("44 runtime and two build inputs", () => {
  expect(new Set(ENV_SUFFIXES).size).toBe(47);
  expect(ENV_SUFFIXES).toContain("ANDROID_UPDATE_DIR");
});

for (const suffix of ENV_SUFFIXES) test("layer and spelling precedence: " + suffix, () => {
  const old = "SWIPEDECK_" + suffix, next = "SWIPEDUCK_" + suffix;
  const pairs = [[old, "file"], [next, "file"]] as const;
  const proc = { [old]: "proc" };
  expect(resolveEnv(suffix, undefined, {})).toMatchObject({ source: "default", value: undefined });
  expect(resolveEnv(suffix, undefined, {}, [[old, "old"]])).toEqual({ key: old, source: "file", value: "old" });
  expect(resolveEnv(suffix, undefined, {}, pairs)).toEqual({ key: next, source: "file", value: "file" });
  expect(resolveEnv(suffix, undefined, proc, pairs)).toEqual({ key: old, source: "process", value: "proc" });
  expect(resolveEnv(suffix, undefined, { [next]: "new" }, pairs).value).toBe("new");
  expect(resolveEnv(suffix, undefined, { ...proc, [next]: "proc" }).key).toBe(next);
  for (const value of ["", 0, false, "invalid\0"]) {
    expect(resolveEnv(suffix, value, proc, pairs).value).toBe(value);
    expect(resolveEnv(suffix, undefined, { [next]: value }, pairs).value).toBe(value);
  }
  const mixed = () => resolveEnv(suffix, undefined, { ...proc, [next]: "new" });
  const files = () => resolveEnv(suffix, undefined, {}, [[old, "old"], [next, "new"]]);
  if (["INBOX_TOKEN", "INBOX_TOKEN_FILE", "AGENT_TOKENS_PATH", "ALLOW_LEGACY_TOKEN", "DISABLE_LEGACY_TOKEN"].includes(suffix)) {
    expect(mixed).toThrow("Conflicting process keys");
    expect(files).toThrow("Conflicting file keys");
  } else {
    expect(mixed().value).toBe("new");
    expect(files().value).toBe("new");
  }
});

test("config selects one spelling, keeps first duplicate and cannot redirect startup", () => {
  const root = mkdtempSync(join(homedir(), "env-"));
  const env: NodeJS.ProcessEnv = { SWIPEDECK_DATA_DIR: root, SWIPEDECK_PORT: "0" };
  writeFileSync(join(root, "config.env"), [
    "SWIPEDUCK_DATA_DIR=/ignore", "SWIPEDECK_CONFIG_ENV=/ignore", "SWIPEDUCK_PORT=9999", "PATH=/ignore",
    "SWIPEDECK_AGENT_NAME=old", "SWIPEDUCK_AGENT_NAME=new", "SWIPEDUCK_AGENT_NAME=later",
  ].join("\n"));
  expect(loadConfigEnv(undefined, env).applied).toEqual(["SWIPEDUCK_AGENT_NAME"]);
  expect(env).toEqual({ SWIPEDECK_DATA_DIR: root, SWIPEDECK_PORT: "0", SWIPEDUCK_AGENT_NAME: "new" });
  writeFileSync(join(root, "config.env"), "SWIPEDUCK_ALLOW_LEGACY_TOKEN=1\nSWIPEDECK_DISABLE_LEGACY_TOKEN=1");
  expect(() => startupConfig(env)).toThrow("Conflicting");
});

test("both executable names share output, exit status and one isolated home", () => {
  const home = mkdtempSync(join(homedir(), "bins-"));
  const bins = Object.entries(pkg.bin).map(([name, path]) => {
    const bin = join(home, name);
    symlinkSync(resolve(path), bin);
    return bin;
  });
  for (const args of [["help"], ["hook", "snippet", "claude"], ["service", "install", "--dry-run"], ["mcp"]]) {
    const runs = bins.map(bin => {
      const p = Bun.spawnSync([bin, ...args], { env: { HOME: home, PATH: process.env.PATH },
        stdin: Buffer.from(args[0] === "mcp" ? '{"jsonrpc":"2.0","id":1,"method":"ping"}\n' : "") });
      return [p.exitCode, p.stdout.toString(), p.stderr.toString()];
    });
    expect(runs[0]).toEqual(runs[1]);
    expect(runs[0]![0]).toBe(args[0] === "service" && process.platform !== "darwin" ? 1 : 0);
    if (args[0] === "mcp") expect(runs[0]![1]).toContain('"id":1');
  }
  expect(existsSync(join(home, ".swipeduck"))).toBe(false);
});
