import { expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ensureDataDir, migratedPath, pinDataDir, resolveDataDir } from "../../src/server/data-dir";
import { buildMediaPolicy, checkMediaPath } from "../../src/server/security";
import { checkBotReplyAttachmentPath } from "../../src/server/bot-reply-attachments";
import { resolveLexiconPath } from "../../src/server/lexicon";

function dirs() {
  const home = mkdtempSync(join(homedir(), "roots-"));
  return { home, old: join(home, ".swipedeck"), next: join(home, ".swipeduck") };
}
const marker = "SWIPEDUCK-MOVED-v1\n";

test("empty, fresh, old only, two directories and explicit isolation", () => {
  const { home, old, next } = dirs();
  expect(resolveDataDir({}, home)).toBe(next);
  expect(existsSync(next)).toBe(false);
  expect(ensureDataDir({}, home)).toBe(next);
  expect(statSync(next).mode & 0o777).toBe(0o700);
  renameSync(next, old);
  expect(ensureDataDir({}, home)).toBe(old);
  expect(existsSync(next)).toBe(false);
  expect(resolveLexiconPath(undefined, home, {})).toBe(join(old, "lexicon.md"));
  const env = {};
  expect(pinDataDir(env, home)).toBe(old);
  mkdirSync(next);
  expect(resolveDataDir(env, home)).toBe(old);
  expect(() => resolveDataDir({}, home)).toThrow("Both");
  const independent = join(home, "other");
  expect(resolveDataDir({ SWIPEDECK_DATA_DIR: independent }, home)).toBe(independent);
  expect(existsSync(independent)).toBe(false);
  expect(resolveDataDir({ SWIPEDUCK_DATA_DIR: next }, home)).toBe(next);
});

test("interrupted move, retry, old explicit paths and rollback preserve one file", () => {
  const { home, old, next } = dirs();
  mkdirSync(old);
  writeFileSync(join(old, "inbox.json"), "state");
  renameSync(old, next);
  expect(resolveDataDir({}, home)).toBe(next);
  writeFileSync(old, marker, { mode: 0o400 });
  for (const env of [{}, { SWIPEDECK_DATA_DIR: old }, { SWIPEDUCK_DATA_DIR: old }]) {
    expect(ensureDataDir(env, home)).toBe(next);
  }
  expect(migratedPath(join(old, "inbox-token"), home)).toBe(join(next, "inbox-token"));
  expect(migratedPath(join(old, "other"), home)).toBe(join(old, "other"));
  unlinkSync(old);
  renameSync(next, old);
  expect(readFileSync(join(resolveDataDir({}, home), "inbox.json"), "utf8")).toBe("state");
  expect(existsSync(next)).toBe(false);
});

test("a missing destination, forged marker, links and inaccessible roots stop before creation", () => {
  const { home, old, next } = dirs();
  writeFileSync(old, marker, { mode: 0o400 });
  expect(() => ensureDataDir({}, home)).toThrow();
  expect(existsSync(next)).toBe(false);
  mkdirSync(next);
  linkSync(old, join(home, "copy"));
  expect(() => resolveDataDir({}, home)).toThrow();
  unlinkSync(old);
  for (const [body, mode] of [[marker, 0o600], [marker.trim(), 0o400], [marker + "x", 0o400]] as const) {
    writeFileSync(old, body, { mode });
    expect(() => resolveDataDir({}, home)).toThrow();
    unlinkSync(old);
  }
  symlinkSync(next, old);
  expect(() => resolveDataDir({}, home)).toThrow();
  unlinkSync(old);
  chmodSync(next, 0o500);
  expect(() => resolveDataDir({}, home)).toThrow();
  chmodSync(next, 0o700);
  mkdirSync(join(next, ".git"));
  symlinkSync(join(home, "missing"), old);
  for (const value of ["", "../bad", "/a/../b", "/a\0b", old, next, join(home, ".ssh", "state")]) {
    expect(() => resolveDataDir({ SWIPEDUCK_DATA_DIR: value, SWIPEDECK_DATA_DIR: home }, home)).toThrow();
  }
});

test("media and bot attachments refuse either private root and aliases", () => {
  const { home, old, next } = dirs();
  for (const root of [old, next]) {
    mkdirSync(root);
    const path = join(root, "notes.md");
    writeFileSync(path, "example");
    const alias = path.replace("/.", "/alias-");
    symlinkSync(root, alias.slice(0, -"/notes.md".length));
    const policy = buildMediaPolicy({ home, roots: [home] });
    for (const target of [path, alias]) {
      expect(checkMediaPath(target, policy).ok).toBe(false);
      expect(checkBotReplyAttachmentPath(target, policy).ok).toBe(false);
    }
  }
});

test("direct and CLI startup plus both stdio entry points share the old store and configuration", async () => {
  const { home, old, next } = dirs();
  mkdirSync(old, { mode: 0o700 });
  const env = { HOME: home, PATH: process.env.PATH, SWIPEDECK_PORT: "0" };
  const config = join(old, "config.env");
  const settings = "SWIPEDUCK_PORT=invalid\nSWIPEDUCK_PROVIDERS=inbox\nSWIPEDUCK_QUESTION_GATE=off\nSWIPEDECK_AGENT_NAME=FromConfig\nSWIPEDUCK_MCP_MAX_WAIT_SECONDS=12\n";
  writeFileSync(config, settings);
  let savedToken = "";
  for (const [entry, ...args] of [["src/server/index.ts"], ["src/cli.ts", "start"]]) {
    const proc = Bun.spawn([process.execPath, entry!, ...args], { env, stdout: "pipe", stderr: "pipe" });
    try {
      const reader = proc.stdout.getReader();
      let output = "";
      let base = "";
      while (!base) {
        const { value, done } = await reader.read();
        if (done) throw Error("unexpected exit before listening");
        output += new TextDecoder().decode(value);
        base = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1] ?? "";
      }
      reader.releaseLock();
      const token = readFileSync(join(old, "inbox-token"), "utf8").trim();
      if (savedToken) expect(token).toBe(savedToken);
      savedToken = token;
      const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
      const msg = { jsonrpc: "2.0", id: 1, method: "tools/list" };
      const http = await fetch(base + "/mcp", { method: "POST", headers, body: JSON.stringify(msg) });
      expect(http.status).toBe(200);
      const tools = (await http.json() as any).result.tools;
      expect(JSON.stringify(tools)).toContain("12 s");
      for (const cmd of [["src/mcp/index.ts"], ["src/cli.ts", "mcp"]]) {
        const mcp = Bun.spawnSync([process.execPath, ...cmd], { env, stdin: Buffer.from(JSON.stringify(msg) + "\n") });
        expect(mcp.exitCode).toBe(0);
        expect(JSON.parse(mcp.stdout.toString()).result.tools).toEqual(tools);
      }
      const response = await fetch(base + "/api/inbox/asks", { method: "POST", headers, body: JSON.stringify({
        title: "One card", question: "Which color?", options: [{ label: "Blue" }, { label: "Red" }], idempotencyKey: "compat",
      }) });
      expect([200, 201]).toContain(response.status);
      const asks = await fetch(base + "/api/inbox/asks?status=pending", { headers });
      expect((await asks.json() as any).asks).toHaveLength(1);
      expect(existsSync(next)).toBe(false);
    } finally {
      proc.kill();
      await proc.exited;
    }
  }
});
