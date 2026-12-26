// #421 U7: the life of an access token and of its store, state by state: expiry and rotation, a store
// that cannot be read (closed across real restarts), recovery, and changes made behind the server's back.

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runDoctor, runToken } from "../../src/cli";
import { AgentTokenError, AgentTokenStore, inspectAgentTokensStore, recoverAgentTokensLegacy } from "../../src/server/agent-tokens";
import { createApp } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy, CSRF_HEADER } from "../../src/server/security";
import { AGENT_TOKENS_MAX, AGENT_TOKENS_MAX_BYTES } from "../../src/shared/agent-tokens";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const T0 = 1_770_000_000_000;
const SHARED = "u7-lifecycle-shared-inbox-token-".padEnd(44, "s");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "sd-u7-life-"));
  dirs.push(dir);
  return dir;
}
const storeIn = (dir: string) => join(dir, "agent-tokens.json");

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (e) {
    if (e instanceof AgentTokenError) return `${e.status} ${e.code}`;
    throw e;
  }
  return "no error";
}

describe("Rotating a token", () => {
  test("an expired token needs a new expiry (409 otherwise), and the old one never comes back through the grace period", () => {
    let now = T0;
    const path = storeIn(tmp());
    const open = () => new AgentTokenStore({ path, env: {}, now: () => now });
    const store = open();
    const { token: first, record } = store.create({ agent: "Forge", expiresInDays: 30 });
    now += 31 * DAY;
    expect(store.verify(first)).toBeNull();

    const before = readFileSync(path, "utf8");
    expect(codeOf(() => store.rotate(record.id))).toBe("409 token_expired");
    expect(codeOf(() => store.rotate(record.id, { graceHours: 168 }))).toBe("409 token_expired");
    expect(readFileSync(path, "utf8")).toBe(before);

    const dead = [first];
    for (const expiresInDays of [30, null]) {
      for (const graceHours of [undefined, 0, 1, 168]) {
        const fresh = store.rotate(record.id, { graceHours, expiresInDays });
        expect(fresh.record).toMatchObject({
          status: "active",
          graceUntil: null,
          previousPrefix: null,
          expiresInDays,
          expiresAt: expiresInDays === null ? null : now + 30 * DAY,
        });
        for (const s of [store, open()]) {
          expect(s.verify(fresh.token)?.agent).toBe("Forge");
          expect(dead.map((token) => s.verify(token))).toEqual(dead.map(() => null));
        }
        // Let it expire again for the next round.
        dead.push(fresh.token, store.rotate(record.id, { graceHours: 0, expiresInDays: 1 }).token);
        now += 2 * DAY;
      }
    }
  });

  test("extending a token does not extend the old one: its grace ends with its own expiry at the latest", () => {
    let now = T0;
    const store = new AgentTokenStore({ path: null, env: {}, now: () => now });
    const old = store.create({ agent: "Forge", expiresInDays: 30 });
    now = T0 + 30 * DAY - 2 * HOUR;
    const fresh = store.rotate(old.record.id, { graceHours: 24, expiresInDays: 90 });
    expect(fresh.record).toMatchObject({ status: "grace", graceUntil: T0 + 30 * DAY, expiresAt: now + 90 * DAY });
    expect(store.verify(old.token)?.viaGracePeriod).toBe(true);
    now = T0 + 30 * DAY;
    expect(store.verify(old.token)).toBeNull();
    expect(store.verify(fresh.token)?.agent).toBe("Forge");
  });

  test("without expiresInDays the expiry stays, and the length it was chosen with survives rotations and old files", () => {
    let now = T0;
    const path = storeIn(tmp());
    const store = new AgentTokenStore({ path, env: {}, now: () => now });
    const week = store.create({ agent: "Forge", expiresInDays: 7 }).record;
    const never = store.create({ agent: "Atlas" }).record;
    now += 3 * DAY;
    expect(store.rotate(week.id).record).toMatchObject({ expiresAt: T0 + 7 * DAY, expiresInDays: 7 });
    expect(store.rotate(week.id, { expiresInDays: 7 }).record).toMatchObject({ expiresAt: now + 7 * DAY, expiresInDays: 7 });
    expect(store.rotate(never.id).record).toMatchObject({ expiresAt: null, expiresInDays: null });

    // A file written before the length was stored.
    const file = JSON.parse(readFileSync(path, "utf8"));
    for (const rec of file.tokens) delete rec.expiresInDays;
    file.tokens.find((r: { id: string }) => r.id === week.id).expiresAt = T0 + 7 * DAY;
    writeFileSync(path, JSON.stringify(file));
    const reread = new AgentTokenStore({ path, env: {}, now: () => now });
    expect(reread.corrupt).toBe(false);
    expect(Object.fromEntries(reread.list().map((r) => [r.agent, r.expiresInDays]))).toEqual({ Forge: 7, Atlas: null });
  });

  test("bad lengths are refused and change nothing", () => {
    const store = new AgentTokenStore({ path: null, env: {}, now: () => T0 });
    const { token, record } = store.create({ agent: "Forge" });
    for (const expiresInDays of [0, -1, 1.5, 3651, "30", true, {}]) {
      expect(codeOf(() => store.rotate(record.id, { expiresInDays }))).toBe("400 bad_expiry");
    }
    expect(codeOf(() => store.rotate(record.id, { expectedPrefix: 1 }))).toBe("400 bad_prefix");
    expect(store.verify(token)?.viaGracePeriod).toBe(false);
  });

  test("a screen that shows an older state cannot stop the token still in use", () => {
    const store = new AgentTokenStore({ path: null, env: {}, now: () => T0 });
    const first = store.create({ agent: "Forge" });
    const seen = first.record.tokenPrefix;
    const second = store.rotate(first.record.id, { expectedPrefix: seen });
    // Pressed twice, repeated after a lost answer, or pressed on another screen: refused, nothing stops.
    expect(codeOf(() => store.rotate(first.record.id, { expectedPrefix: seen }))).toBe("409 token_changed");
    expect(store.verify(first.token)?.viaGracePeriod).toBe(true);
    expect(store.verify(second.token)?.viaGracePeriod).toBe(false);
    // Knowingly rotating again stops the first one at once: only one old token is ever kept.
    const third = store.rotate(first.record.id, { expectedPrefix: second.record.tokenPrefix });
    expect(store.verify(first.token)).toBeNull();
    expect(store.verify(second.token)?.viaGracePeriod).toBe(true);
    expect(store.verify(third.token)?.viaGracePeriod).toBe(false);
  });

  test("the browser API takes expiresInDays and expectedPrefix, and answers 409 with the reason", async () => {
    let now = T0;
    const dir = tmp();
    const host = "127.0.0.1:4177";
    const csrf = "u7-lifecycle-csrf-".padEnd(44, "c");
    const app = createApp({
      providers: "inbox",
      liveEnabled: true,
      token: csrf,
      inboxToken: SHARED,
      inboxStorePath: null,
      historyStorePath: null,
      agentTokensPath: storeIn(dir),
      agentTokensEnv: {},
      agentTokensNow: () => now,
      allowedHosts: buildAllowedHosts(""),
      mediaPolicy: buildMediaPolicy({ roots: [dir] }),
      log: () => {},
    });
    const { record } = app.agentTokens.create({ agent: "Forge", expiresInDays: 30 });
    const rotate = async (body: unknown) => {
      const res = await app.fetch(
        new Request(`http://${host}/api/agent-tokens/${record.id}/rotate`, {
          method: "POST",
          headers: { host, origin: `http://${host}`, [CSRF_HEADER]: csrf, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      return { status: res.status, body: (await res.json()) as any };
    };
    now += 31 * DAY;
    expect(await rotate({ graceHours: 24 })).toMatchObject({ status: 409, body: { code: "token_expired" } });
    expect(await rotate({ expiresInDays: 30, expectedPrefix: "sd_ag_----" })).toMatchObject({ status: 409, body: { code: "token_changed" } });
    const done = await rotate({ graceHours: 24, expiresInDays: 30, expectedPrefix: record.tokenPrefix });
    expect(done).toMatchObject({ status: 200, body: { record: { status: "active", expiresAt: now + 30 * DAY, expiresInDays: 30 } } });
    expect(app.agentTokens.verify(done.body.token)?.agent).toBe("Forge");
    app.agentTokens.dispose();
  });
});

describe("Limits and failed writes", () => {
  test("at 64 tokens only issuing is refused, and removing a revoked one makes room", () => {
    const store = new AgentTokenStore({ path: storeIn(tmp()), env: {}, now: () => T0 });
    const all = Array.from({ length: AGENT_TOKENS_MAX }, (_, i) => store.create({ agent: `Agent ${i}` }));
    expect(codeOf(() => store.create({ agent: "One more" }))).toBe("429 token_limit");
    expect(store.rotate(all[0]!.record.id).record.agent).toBe("Agent 0");
    store.revoke(all[1]!.record.id);
    expect(codeOf(() => store.create({ agent: "One more" }))).toBe("429 token_limit");
    store.delete(all[1]!.record.id);
    expect(store.create({ agent: "One more" }).record.status).toBe("active");
  });

  test("a store that cannot be written keeps every token as it was, and works again afterwards", () => {
    const store = new AgentTokenStore({ path: storeIn(tmp()), env: {}, now: () => T0 });
    const { token, record } = store.create({ agent: "Forge" });
    const write = spyOn(fs, "writeFileSync").mockImplementation(() => {
      throw new Error("ENOSPC");
    });
    try {
      for (const op of [
        () => store.create({ agent: "Atlas" }),
        () => store.rotate(record.id, { graceHours: 0 }),
        () => store.revoke(record.id),
        () => store.updatePolicy({ allowLegacyShared: false }),
      ]) {
        expect(codeOf(op)).toBe("503 store_write_failed");
      }
    } finally {
      write.mockRestore();
    }
    expect(store.verify(token)?.viaGracePeriod).toBe(false);
    expect([store.list().length, store.isLegacySharedAllowed(), store.readOnly]).toEqual([1, true, false]);
    expect(store.rotate(record.id).record.status).toBe("grace");
  });
});

/** Every way the store can be unreadable at start. */
const BROKEN: Record<string, (path: string) => void> = {
  "not JSON": (path) => writeFileSync(path, "{half a rec"),
  empty: (path) => writeFileSync(path, ""),
  "unknown schema version": (path) => writeFileSync(path, JSON.stringify({ v: 99, tokens: [] })),
  "one bad record": (path) => {
    const file = JSON.parse(readFileSync(path, "utf8"));
    file.tokens[0].tokenHash = "x";
    writeFileSync(path, JSON.stringify(file));
  },
  "too large": (path) => writeFileSync(path, "x".repeat(AGENT_TOKENS_MAX_BYTES + 1)),
  "not readable": (path) => chmodSync(path, 0o000),
  "moved aside by a start that was cut off": (path) => renameSync(path, `${path}.unreadable-${T0}`),
};

describe("A store that cannot be read stays closed until the owner recovers it", () => {
  for (const [name, breakStore] of Object.entries(BROKEN)) {
    test(`${name}: closed on every start, nothing on disk changes, open after recovery`, () => {
      const dir = tmp();
      const path = storeIn(dir);
      const { token } = new AgentTokenStore({ path, env: {}, now: () => T0 }).create({ agent: "Forge" });
      breakStore(path);
      const names = readdirSync(dir).sort();

      for (let start = 1; start <= 3; start++) {
        const store = new AgentTokenStore({ path, env: {}, now: () => T0 + start * HOUR });
        expect([start, store.corrupt, store.readOnly, store.isLegacySharedAllowed(), store.verify(token)]).toEqual([start, true, true, false, null]);
        expect(codeOf(() => store.create({ agent: "Atlas" }))).toBe("503 store_readonly");
        store.dispose();
        expect(readdirSync(dir).sort()).toEqual(names);
      }
      expect(inspectAgentTokensStore({ SWIPEDECK_DATA_DIR: dir })).toMatchObject({ corrupt: true });

      const res = recoverAgentTokensLegacy({ SWIPEDECK_DATA_DIR: dir }, T0 + DAY);
      const after = new AgentTokenStore({ path, env: {}, now: () => T0 + DAY });
      expect([after.corrupt, after.readOnly, after.isLegacySharedAllowed()]).toEqual([false, false, true]);
      // Where only the permissions were wrong the records are still there; otherwise the original is kept aside.
      const readable = name === "not readable";
      expect(after.list().length).toBe(readable ? 1 : 0);
      expect(res.action).toBe(readable ? "updated" : name.startsWith("moved") ? "created" : "recovered_corrupt");
      if (res.backupPath) expect(statSync(res.backupPath).mode & 0o777).toBe(0o600);
    });
  }

  test("a first start without a store stays open, also next to other files", () => {
    const dir = tmp();
    writeFileSync(join(dir, "inbox.json.unreadable-1"), "{");
    const store = new AgentTokenStore({ path: storeIn(dir), env: {}, now: () => T0 });
    expect([store.corrupt, store.readOnly, store.isLegacySharedAllowed()]).toEqual([false, false, true]);
    expect(new AgentTokenStore({ path: join(dir, "new", "agent-tokens.json"), env: {} }).isLegacySharedAllowed()).toBe(true);
    expect(store.create({ agent: "Forge" }).record.status).toBe("active");
  });

  test("recovery cut off at any step leaves the store closed or recovered, never open by accident", () => {
    for (const step of ["copyFileSync", "chmodSync", "writeFileSync", "renameSync"] as const) {
      const dir = tmp();
      const path = storeIn(dir);
      writeFileSync(path, "{broken", { mode: 0o600 });
      const cut = spyOn(fs, step).mockImplementation(() => {
        throw new Error("killed");
      });
      try {
        recoverAgentTokensLegacy({ SWIPEDECK_DATA_DIR: dir }, T0);
      } catch {
        /* cut off */
      } finally {
        cut.mockRestore();
      }
      const recovered = existsSync(path) && readFileSync(path, "utf8") !== "{broken";
      expect([step, new AgentTokenStore({ path, env: {} }).isLegacySharedAllowed()]).toEqual([step, recovered]);
      recoverAgentTokensLegacy({ SWIPEDECK_DATA_DIR: dir }, T0 + 1);
      expect(new AgentTokenStore({ path, env: {} }).isLegacySharedAllowed()).toBe(true);
    }
  });

  test("two real server starts on a broken store refuse the shared and the per-agent token; recovery opens the third", async () => {
    const home = tmp();
    const dir = join(home, "data");
    mkdirSync(dir, { mode: 0o700 });
    const path = storeIn(dir);
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "",
      HOME: home,
      SWIPEDECK_DATA_DIR: dir,
      SWIPEDECK_HOST: "127.0.0.1",
      SWIPEDECK_PORT: "0",
      SWIPEDECK_PROVIDERS: "inbox",
      SWIPEDECK_INBOX_TOKEN: SHARED,
      SWIPEDECK_LEXICON_SYNC: "0",
    };
    const root = resolve(import.meta.dir, "../..");
    /** Starts the real server process, asks it with each token, and stops it again. */
    const startAndAsk = async (...tokens: string[]): Promise<number[]> => {
      const proc = Bun.spawn([process.execPath, join(root, "src/server/index.ts")], { cwd: root, env, stdout: "pipe", stderr: "ignore" });
      const reader = proc.stdout.getReader();
      try {
        let out = "";
        let origin = "";
        while (!origin) {
          const { value, done } = await reader.read();
          if (done) throw new Error(`server ended early: ${out}`);
          out += new TextDecoder().decode(value);
          origin = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(out)?.[1] ?? "";
        }
        const ask = (token: string) => fetch(`${origin}/api/inbox/health`, { headers: { authorization: `Bearer ${token}` } });
        return (await Promise.all(tokens.map(ask))).map((res) => res.status);
      } finally {
        reader.releaseLock();
        proc.kill("SIGTERM");
        await proc.exited;
      }
    };

    // First use: no store yet, the shared token works.
    expect(await startAndAsk(SHARED)).toEqual([200]);
    const { token } = new AgentTokenStore({ path, env: {} }).create({ agent: "Forge" });
    expect(await startAndAsk(SHARED, token)).toEqual([200, 200]);

    writeFileSync(path, "{broken");
    expect(await startAndAsk(SHARED, token)).toEqual([401, 401]);
    expect(await startAndAsk(SHARED, token)).toEqual([401, 401]);

    const cli = Bun.spawnSync([process.execPath, "src/cli.ts", "token", "recovery", "--enable-legacy"], { cwd: root, env });
    expect(cli.exitCode).toBe(0);
    expect(cli.stdout.toString()).toContain("restart SWIPEDECK");
    expect(await startAndAsk(SHARED, token)).toEqual([200, 401]);
  }, 60_000);
});

describe("Changes made while the server runs", () => {
  test("the recovery command's result survives the running server", () => {
    let now = T0;
    const dir = tmp();
    const path = storeIn(dir);
    const running = new AgentTokenStore({ path, env: {}, now: () => now, lastUsedFlushMs: 0 });
    const { token, record } = running.create({ agent: "Forge" });
    running.updatePolicy({ allowLegacyShared: false });

    expect(recoverAgentTokensLegacy({ SWIPEDECK_DATA_DIR: dir }, now).action).toBe("updated");
    const recovered = readFileSync(path, "utf8");
    now += HOUR;
    expect(running.verify(token)?.agent).toBe("Forge"); // would write lastUsedAt
    for (const op of [() => running.create({ agent: "Atlas" }), () => running.rotate(record.id), () => running.revoke(record.id)]) {
      expect(codeOf(op)).toBe("409 store_changed");
    }
    running.dispose();
    expect(readFileSync(path, "utf8")).toBe(recovered);

    const restarted = new AgentTokenStore({ path, env: {}, now: () => now });
    expect([restarted.isLegacySharedAllowed(), restarted.verify(token)?.agent]).toEqual([true, "Forge"]);
  });

  test("a deleted store is written again with the current state, and rewriting the same content is no change", () => {
    const path = storeIn(tmp());
    const store = new AgentTokenStore({ path, env: {}, now: () => T0 });
    store.create({ agent: "Forge" });
    store.updatePolicy({ allowLegacyShared: false });
    writeFileSync(path, readFileSync(path, "utf8"));
    store.create({ agent: "Atlas" });
    rmSync(path);
    store.create({ agent: "Nova" });
    const reread = new AgentTokenStore({ path, env: {}, now: () => T0 });
    expect([reread.list().length, reread.isLegacySharedAllowed()]).toEqual([3, false]);
  });
});

describe("Recovery command and doctor say what to do next", () => {
  const recover = (env: NodeJS.ProcessEnv) => {
    const out: string[] = [];
    const code = runToken({ "enable-legacy": true }, (l) => out.push(l), env, (l) => out.push(l), ["recovery"]);
    return { code, text: out.join("\n") };
  };

  test("an unreadable store: the lost tokens and the restart are named", () => {
    const dir = tmp();
    writeFileSync(storeIn(dir), "{broken");
    const { code, text } = recover({ SWIPEDECK_DATA_DIR: dir });
    expect(code).toBe(0);
    expect(text).toContain("per-agent tokens in it are lost");
    expect(text).toContain("restart SWIPEDECK");
  });

  test("SWIPEDECK_DISABLE_LEGACY_TOKEN=1 keeps the shared token off: said, not hidden", () => {
    const { code, text } = recover({ SWIPEDECK_DATA_DIR: tmp(), SWIPEDECK_DISABLE_LEGACY_TOKEN: "1" });
    expect(code).toBe(0);
    expect(text).toContain("SWIPEDECK_DISABLE_LEGACY_TOKEN");
  });

  test("a symlinked store is refused with the way out", () => {
    const dir = tmp();
    symlinkSync(join(dir, "elsewhere.json"), storeIn(dir));
    const { code, text } = recover({ SWIPEDECK_DATA_DIR: dir });
    expect(code).toBe(1);
    expect(text).toContain("Move the link away");
  });

  test("the server uses the same store as the command and doctor (SWIPEDECK_AGENT_TOKENS_PATH)", async () => {
    const dir = tmp();
    const path = join(dir, "elsewhere", "agent-tokens.json");
    const env = { SWIPEDECK_DATA_DIR: dir, SWIPEDECK_AGENT_TOKENS_PATH: path };
    const app = createApp({ providers: "inbox", liveEnabled: true, inboxToken: SHARED, agentTokensEnv: env, log: () => {} });
    expect(app.agentTokens.path).toBe(path);
    app.agentTokens.dispose();

    mkdirSync(join(dir, "elsewhere"), { mode: 0o700 });
    writeFileSync(`${path}.unreadable-1`, "{");
    const lines: string[] = [];
    const offline = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    await runDoctor((l) => lines.push(l), { env, fetch: offline });
    expect(lines.join("\n")).toContain("unreadable copy of it exists");
  });
});
