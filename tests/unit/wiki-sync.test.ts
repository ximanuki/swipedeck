import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite, Lexicon, resolveLexiconPath, type LexiconMutationEvent } from "../../src/server/lexicon";
import { LexiconSyncScheduler, loadLexiconSyncConfig } from "../../src/server/wiki-sync";
import { startServer } from "../../src/server/index";
import { EXIT_WITH_PARENT, track } from "../fixtures/children";

let dir: string;
let path: string;
const schedulers: LexiconSyncScheduler[] = [];
beforeEach(() => {
  dir = mkdtempSync("/tmp/sd-sync-");
  path = join(dir, "words here.md");
});
afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) {
    scheduler.dispose();
    await scheduler.flush();
  }
  rmSync(dir, { recursive: true, force: true });
});

function make(env: NodeJS.ProcessEnv, warn = (_msg: string) => {}) {
  const scheduler = new LexiconSyncScheduler(loadLexiconSyncConfig(env), path, warn);
  schedulers.push(scheduler);
  return scheduler;
}

function command(script: string, ...args: string[]) {
  const file = join(dir, "sync.ts");
  writeFileSync(file, script);
  return {
    SWIPEDECK_LEXICON_SYNC_BIN: process.execPath,
    SWIPEDECK_LEXICON_SYNC_ARGS: JSON.stringify([file, ...args]),
    SWIPEDECK_LEXICON_SYNC_DEBOUNCE_MS: "10",
    SWIPEDECK_LEXICON_SYNC_TIMEOUT_MS: "1000",
  };
}

async function waitForFile(file: string) {
  const start = Date.now();
  while (!existsSync(file) && Date.now() - start < 2000) await Bun.sleep(5);
  expect(existsSync(file)).toBe(true);
}

test("disabled and invalid sync configs never start a child", async () => {
  const off = make({});
  off.schedule("test");
  await off.flush();
  expect(off.getStatus()).toMatchObject({ enabled: false, configError: null, runCount: 0 });
  for (const [bin, args] of [["relative", ""], ["/bad\0bin", ""], ["/abs", "{"], ["/abs", "{}"], ["/abs", "[1]"], ["/abs", JSON.stringify(["a\0b"])]]) {
    const s = make({ SWIPEDECK_LEXICON_SYNC_BIN: bin, SWIPEDECK_LEXICON_SYNC_ARGS: args });
    s.schedule("test");
    await s.flush();
    expect(s.getStatus()).toMatchObject({ enabled: false, runCount: 0 });
    expect(s.getStatus().configError).toBeTruthy();
  }
  expect(loadLexiconSyncConfig({})).toMatchObject({ debounceMs: 1500, timeoutMs: 30000, args: [] });
  for (const [raw, debounceMs, timeoutMs] of [["-2", 0, 1000], ["999999", 60000, 120000]] as const) {
    expect(loadLexiconSyncConfig({ SWIPEDECK_LEXICON_SYNC_DEBOUNCE_MS: raw, SWIPEDECK_LEXICON_SYNC_TIMEOUT_MS: raw })).toMatchObject({ debounceMs, timeoutMs });
  }
});

test("each committed mutation fires once, no-op, failed and memory writes never do", async () => {
  const events: LexiconMutationEvent[] = [];
  const hook = (event: LexiconMutationEvent) => {
    events.push(event);
    throw new Error("bad hook");
  };
  const lex = new Lexicon(path, undefined, hook);
  await lex.addUnknown([], "test");
  expect(existsSync(path)).toBe(false);
  await lex.addUnknown(["one"], "test");
  await lex.backfillNotes([{ word: "one", note: "first" }]);
  await lex.backfillNotes([{ word: "one", note: "ignored" }]);
  await lex.setNote("one", "first");
  await lex.setKnown("one", false);
  await lex.add("one", "first");
  await lex.setKnown("one", true);
  await lex.setNote("one", "edited");
  await lex.add("two", "");
  await lex.remove("two");
  await expect(lex.remove("two")).rejects.toThrow();
  await new Lexicon(null, undefined, hook).add("example", "");
  expect(events.map((e) => e.reason)).toEqual(["addUnknown", "backfillNotes", "setKnown", "setNote", "add", "remove"]);
  expect(events.every((e) => e.changed && e.lexiconPath === path)).toBe(true);
});

test("addWord schedules sync only for a successful new entry", async () => {
  const seeded = new Lexicon(path);
  await seeded.addUnknown(["PendingSyncWord"], "owner");
  await seeded.add("KnownSyncWord", "既存の説明", true, "owner");
  const sync = make(command("process.exit(0)"));
  const events: LexiconMutationEvent[] = [];
  const lex = new Lexicon(path, undefined, (event) => {
    events.push(event);
    sync.schedule(event.reason);
  });
  const added = await lex.addWord({ word: "NewSyncWord", note: "新規登録の説明" }, "SyncAgent");
  expect(added).toMatchObject({ added: true, status: "added" });
  expect(events).toEqual([{ reason: "addWord", lexiconPath: path, changed: true }]);
  await sync.flush();
  expect(sync.getStatus()).toMatchObject({ status: "ok", runCount: 1, lastReason: "addWord" });

  for (const [word, status] of [
    ["PendingSyncWord", "already_exists_pending"],
    ["NewSyncWord", "already_exists_with_note"],
    ["KnownSyncWord", "already_exists_known"],
  ]) {
    await expect(lex.addWord({ word, note: "上書きしない" }, "OtherAgent")).resolves.toMatchObject({ added: false, status });
  }
  await expect(lex.addWord({ word: "\n", note: "説明" })).rejects.toMatchObject({ code: "bad_word" });
  await expect(lex.addWord({ word: "OtherWord", note: "sk-ant-" + "a".repeat(24) })).rejects.toMatchObject({ code: "secret_detected" });
  await sync.flush();
  expect(events).toEqual([{ reason: "addWord", lexiconPath: path, changed: true }]);
  expect(sync.getStatus().runCount).toBe(1);
});

test("same-mtime replacements survive reads and queued edits, including backfill", async () => {
  const lex = new Lexicon(path);
  await lex.add("one", "");
  const merged = join(dir, "merge.md");
  const time = new Date(1700000000000);
  utimesSync(path, time, time);
  lex.entries();
  for (const word of ["two", "three"]) {
    writeFileSync(merged, readFileSync(path));
    await new Lexicon(merged).add(word, "remote");
    utimesSync(merged, time, time);
    renameSync(merged, path);
    if (word === "two") expect(lex.entries().length).toBe(2);
  }
  await Promise.all([lex.backfillNotes([{ word: "one", note: "filled" }]), lex.setKnown("two", true)]);
  expect(new Lexicon(path).entries().map((e) => e.note)).toEqual(["filled", "remote", "remote"]);
});

test("swapped-in and dangling symlinks are refused on read and write", async () => {
  const lex = new Lexicon(path);
  await lex.add("one", "");
  const target = join(dir, "target.md");
  renameSync(path, target);
  symlinkSync(target, path);
  for (const dangling of [false, true]) {
    if (dangling) rmSync(target);
    expect(() => resolveLexiconPath(path)).toThrow(/symlink/);
    expect(() => lex.entries()).toThrow(/symlink/);
    expect(() => atomicWrite(path, "")).toThrow(/symlink/);
    await expect(lex.add("blocked", "")).rejects.toThrow(/symlink/);
  }
});

test("burst coalesces, argv stays literal and only standalone placeholders expand", async () => {
  const marker = join(dir, "injected");
  const arg = "$(touch " + marker + "); touch " + marker;
  const out = join(dir, "runs");
  const sync = make(command(`
    import { appendFileSync } from "node:fs";
    appendFileSync(process.argv[2], JSON.stringify([...process.argv.slice(3), process.env.SWIPEDECK_LEXICON_PATH, process.env.SWIPEDECK_SYNC_REASON, process.env.SWIPEDUCK_LEXICON_PATH, process.env.SWIPEDUCK_SYNC_REASON]));
  `, out, arg, "{{LEXICON_PATH}}", "pre{{LEXICON_PATH}}"));
  const lex = new Lexicon(path, undefined, (e) => sync.schedule(e.reason));
  await Promise.all([lex.add("one", ""), lex.add("two", ""), lex.setKnown("two", true)]);
  await sync.flush();
  expect(JSON.parse(readFileSync(out, "utf8"))).toEqual([arg, path, "pre{{LEXICON_PATH}}", path, "setKnown", path, "setKnown"]);
  expect(existsSync(marker)).toBe(false);
  const status = sync.getStatus();
  expect(Object.isFrozen(status)).toBe(true);
  expect(status).toMatchObject({ status: "ok", runCount: 1, lastExitCode: 0, lastError: null, inFlight: false });
  expect(status.lastSuccessAt).toBeTruthy();
});

test("writes complete while a child is gated, one latest-reason rerun follows without overlap", async () => {
  const log = join(dir, "log");
  const release = join(dir, "release");
  const sync = make(command(`
    import { appendFileSync, existsSync } from "node:fs";
    appendFileSync(process.argv[2], "start ");
    while (!existsSync(process.argv[3])) await Bun.sleep(5);
    appendFileSync(process.argv[2], "end ");
  `, log, release));
  const lex = new Lexicon(path, undefined, (e) => sync.schedule(e.reason));
  await lex.add("one", "");
  await waitForFile(log);
  const drain = sync.flush();
  await lex.setNote("one", "first");
  await lex.setKnown("one", true);
  expect(sync.getStatus()).toMatchObject({ inFlight: true, pendingRerun: true, runCount: 1 });
  writeFileSync(release, "go");
  await drain;
  expect(readFileSync(log, "utf8")).toBe("start end start end ");
  expect(sync.getStatus()).toMatchObject({ runCount: 2, lastReason: "setKnown", pendingRerun: false, errorCount: 0 });
});

test("sync child gets the normal environment without SwipeDeck credentials", async () => {
  const keys = ["SWIPEDECK_INBOX_TOKEN", "SWIPEDECK_INBOX_TOKEN_FILE", "SWIPEDECK_SESSION_SECRET_V2", "SWIPEDECK_AUTH_TOKEN",
    "SWIPEDUCK_INBOX_TOKEN", "SWIPEDUCK_INBOX_TOKEN_FILE", "SWIPEDUCK_SESSION_SECRET_V2", "SWIPEDUCK_AUTH_TOKEN_EXTRA"];
  const old = { ...process.env };
  const out = join(dir, "environment");
  const sync = make(command(`
    const keys = JSON.parse(process.argv[3]);
    await Bun.write(process.argv[2], JSON.stringify(keys.filter(k => k in process.env)));
  `, out, JSON.stringify([...keys, "PATH", "HOME", "LANG", "TZ"])));
  try {
    for (const key of keys) process.env[key] = "test-only";
    process.env.LANG = "C";
    process.env.TZ = "UTC";
    sync.schedule("edit");
    await sync.flush();
    expect(JSON.parse(readFileSync(out, "utf8"))).toEqual(["PATH", "HOME", "LANG", "TZ"]);
    for (const key of keys) expect(process.env[key]).toBe("test-only");
  } finally {
    for (const key of [...keys, "LANG", "TZ"]) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  }
});

for (const [script, status, code, error] of [
  ["console.error('password=hidden ' + 'x'.repeat(600)); process.exit(1)", "error", 1, "[REDACTED]"],
  ["console.error('token=hidden'); process.exit(2)", "conflict", 2, "[REDACTED]"],
  ["console.log(JSON.stringify({ conflicts: ['secret=hidden'] }))", "conflict", 0, "[REDACTED]"],
  ["console.log(JSON.stringify({ padding: ' '.repeat(9000), conflicts: ['item'] }))", "conflict", 0, "conflict"],
  ["console.error(' '.repeat(8192) + 'hidden'); process.exit(1)", "error", 1, "sync failed"],
  ["console.log('x'.repeat(256 * 1024 + 1))", "error", null, "output limit"],
  ["", "error", null, "ENOENT"],
  ["await Bun.sleep(10000)", "error", null, "timeout"],
] as const) {
  test("isolated sync result " + error + " / " + code, async () => {
    const warnings: string[] = [];
    const sync = make(script ? command(script) : { SWIPEDECK_LEXICON_SYNC_BIN: join(dir, "missing"), SWIPEDECK_LEXICON_SYNC_DEBOUNCE_MS: "0" }, (s) => warnings.push(s));
    sync.schedule("edit");
    await sync.flush();
    const snapshot = sync.getStatus();
    expect(snapshot).toMatchObject({ status, lastExitCode: code, errorCount: +(status === "error"), conflictCount: +(status === "conflict"), runCount: 1, inFlight: false });
    expect(snapshot.lastError).toContain(error);
    expect(snapshot.lastError!.length).toBeLessThanOrEqual(500);
    expect(warnings).toHaveLength(1);
    expect(warnings.join("")).not.toContain("hidden");
    await Bun.sleep(30);
    expect(sync.getStatus().runCount).toBe(1);
  });
}

function shellWrapper(pidFile: string) {
  // The wrapper exits on TERM. Its child closes both pipes and requires group KILL.
  const script = `/bin/sh -c 'trap "" TERM; echo $$ > "$1"; exec sleep 30' child "$1" >/dev/null 2>&1 &
    wait`;
  return {
    SWIPEDECK_LEXICON_SYNC_BIN: "/bin/sh",
    SWIPEDECK_LEXICON_SYNC_ARGS: JSON.stringify(["-c", script, "wrapper", pidFile]),
    SWIPEDECK_LEXICON_SYNC_DEBOUNCE_MS: "0",
  };
}

async function expectGone(pidFile: string) {
  const pid = Number(readFileSync(pidFile, "utf8"));
  expect(pid).toBeGreaterThan(1);
  // Give init time to reap an already killed descendant.
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      expect((err as NodeJS.ErrnoException).code).toBe("ESRCH");
      return;
    }
    await Bun.sleep(10);
  }
  process.kill(pid, "SIGKILL");
  throw new Error("sync descendant survived shutdown");
}

for (const action of ["timeout", "dispose"] as const) {
  test.skipIf(process.platform === "win32")(`${action} kills the whole sync process group`, async () => {
    const file = join(dir, "sleep.pid");
    const sync = make({ ...shellWrapper(file), SWIPEDECK_LEXICON_SYNC_TIMEOUT_MS: action === "timeout" ? "1000" : "30000" });
    sync.schedule("edit");
    await waitForFile(file);
    const start = Date.now();
    if (action === "dispose") sync.dispose();
    await sync.flush();
    await expectGone(file);
    expect(Date.now() - start).toBeLessThan(3500);
    expect(sync.getStatus()).toMatchObject({ inFlight: false, status: action === "timeout" ? "error" : "disabled" });
    if (action === "timeout") expect(sync.getStatus().lastError).toContain("timeout");
  });
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  test.skipIf(process.platform === "win32")(`server cleans up active sync and exits by ${signal}`, async () => {
    const file = join(dir, "sleep.pid");
    const server = track(Bun.spawn([process.execPath, ...EXIT_WITH_PARENT, "-e", `
      import { startServer } from "./src/server/index";
      const { app } = startServer({ port: 0, providers: "inbox", inboxToken: "a".repeat(44), inboxStorePath: null });
      app.lexiconSync.schedule("edit");
      setInterval(() => {}, 1000);
    `], { env: { ...process.env, ...shellWrapper(file), SWIPEDECK_LEXICON_PATH: path } }));
    const watchdog = setTimeout(() => server.kill("SIGKILL"), 4000);
    try {
      await waitForFile(file);
      server.kill(signal);
      await server.exited;
      await expectGone(file);
      expect(server.signalCode).toBe(signal);
    } finally {
      clearTimeout(watchdog);
      if (server.exitCode === null && !server.signalCode) server.kill("SIGKILL");
    }
  });
}

test("dispose cancels debounce and ignores later schedules", async () => {
  const s = make(command("process.exit(1)"));
  s.schedule("edit");
  const drain = s.flush();
  s.dispose();
  s.schedule("later");
  await drain;
  expect(s.getStatus()).toMatchObject({ enabled: false, runCount: 0 });
});

test("HTTP returns before child finishes, status needs Bearer auth, stop terminates active sync", async () => {
  const started = join(dir, "started");
  const env = command('await Bun.write(process.argv[2], "started"); await Bun.sleep(10000)', started);
  const old = { ...process.env };
  Object.assign(process.env, env);
  const token = "a".repeat(44);
  const { app, server } = startServer({ port: 0, providers: "inbox", inboxToken: token, inboxStorePath: null, lexiconPath: path });
  try {
    const url = "http://127.0.0.1:" + server.port;
    const response = await fetch(url + "/api/lexicon", {
      method: "POST", headers: { origin: url, "content-type": "application/json", "x-swipedeck-token": app.token },
      body: JSON.stringify({ op: "add", word: "new", mode: "live", confirmLive: true }),
    });
    expect(response.status).toBe(200);
    await waitForFile(started);
    const endpoint = url + "/api/inbox/lexicon/sync-status";
    expect((await fetch(endpoint)).status).toBe(401);
    expect(await (await fetch(endpoint, { headers: { authorization: "Bearer " + token } })).json()).toMatchObject({ inFlight: true, runCount: 1 });
  } finally {
    await server.stop(true);
    for (const k of Object.keys(env)) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  }
  await app.lexiconSync.flush();
  expect(app.lexiconSync.getStatus()).toMatchObject({ enabled: false, inFlight: false });
});
