// `orca worktree ps` answered 863 KB against a limit of 1 MiB, and past it the "working" marks went away
// without a word (#568).
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRunner, OrcaAdapter } from "../../src/server/orca-adapter";

const dir = mkdtempSync(join(tmpdir(), "swipedeck-runner-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A stand-in for the CLI whose `worktree ps` holds one working bot and `padding` more bytes. */
function cli(padding: number): string {
  const bin = join(dir, `orca-${padding}`);
  writeFileSync(bin, `#!${process.execPath}
const [a, b] = process.argv.slice(2);
const result = a === "worktree" ? { worktrees: [{ bot: "Atlas", botHome: true, agents: [{ orcaSessionId: "s", state: "working" }] }], pad: "x".repeat(${padding}) }
  : b === "list" ? { bots: [{ id: "a", name: "Atlas" }] } : { items: [], counts: {} };
await Bun.write(Bun.stdout, JSON.stringify({ ok: true, result }));
`);
  chmodSync(bin, 0o700);
  return bin;
}

describe("size of an Orca answer", () => {
  test("a fleet of three times today's size still shows who is working", async () => {
    const logs: string[] = [];
    const adapter = new OrcaAdapter(bunRunner(cli(3 * 1024 * 1024), 20_000, { log: (m) => logs.push(m) }), () => null, { from: "t" });
    expect((await adapter.fetchQueue()).bots).toMatchObject([{ name: "Atlas", selfWorking: true }]);
    expect(logs).toEqual([]);
  });

  test("an answer over the limit is dropped, and logged once without its arguments", async () => {
    const logs: string[] = [];
    const run = bunRunner(cli(4096), 20_000, { maxBytes: 1024, log: (m) => logs.push(m) });
    for (let i = 0; i < 2; i++) {
      expect(await run(["worktree", "ps", "--private-text"])).toMatchObject({ code: -1, stdout: "", overflow: true, stderr: "answer over 1024 bytes was dropped" });
    }
    expect(logs).toEqual(["[orca] worktree ps: answer over 1024 bytes was dropped"]);
    expect((await run(["bot", "list"])).code).toBe(0);
  });
});
