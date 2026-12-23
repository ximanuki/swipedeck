// #542: a script run directly from anywhere under tests/ never falls back to the owner's ~/.swipedeck;
// the server and an install below some other "tests" folder still do.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const home = realpathSync(mkdtempSync(join(tmpdir(), "swipedeck-guard-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));

/** Runs a script as its own process, with a throwaway home and no SWIPEDECK_DATA_DIR. */
function run(script: string) {
  const { SWIPEDECK_DATA_DIR: _, ...env } = process.env;
  const r = Bun.spawnSync([process.execPath, script], { cwd: home, env: { ...env, HOME: home } });
  return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString() };
}

test("a helper deeper under tests/ is stopped before it reaches the real data directory", () => {
  const r = run(join(ROOT, "tests/unit/helpers/data-dir-probe.ts"));
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("a test must not use the real ~/.swipedeck");
});

test("scripts outside this repository's tests/ are not affected, even below a folder named tests", () => {
  const dir = join(home, "tests/unit");
  mkdirSync(dir, { recursive: true });
  const script = join(dir, "start.ts");
  writeFileSync(script, `import { resolveDataDir } from ${JSON.stringify(join(ROOT, "src/server/security.ts"))};\nconsole.log(resolveDataDir());\n`);
  expect(run(script)).toEqual({ code: 0, out: join(home, ".swipedeck"), err: "" });
});
