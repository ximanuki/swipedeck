// The stdio bridge must not outlive its client (#568): an orphaned one spun on a broken stderr and grew to
// 44 GB. Real processes; every one is SIGKILLed after the test, so a regression cannot fill the machine.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { closeSync, constants, mkdtempSync, openSync, readSync, realpathSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createMcpHandler } from "../../src/mcp/protocol";
import { startServer, type App } from "../../src/server/index";
import { killChildren, track } from "../fixtures/children";

const ROOT = resolve(import.meta.dir, "../..");
const BRIDGE = join(ROOT, "src/mcp/index.ts");
const HOST = join(ROOT, "tests/fixtures/mcp-host.ts");
const TOKEN = "mcp-orphan-inbox-token-".padEnd(48, "o");
/** The promise under test: gone within 5 s of losing the client. */
const LIMIT_MS = 5_000;
/** Bridges that are not this process's own children, so killChildren() does not know them. */
const orphans = new Set<number>();

let dir: string;
let app: App;
let server: ReturnType<typeof startServer>["server"];
let base: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-mcp-orphan-")));
  ({ app, server } = startServer({ host: "127.0.0.1", port: 0, providers: "inbox", inboxToken: TOKEN, inboxStorePath: null, lexiconPath: join(dir, "LEXICON.md") }));
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(async () => {
  for (const pid of orphans) if (alive(pid)) process.kill(pid, "SIGKILL");
  await killChildren();
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

const env = () => ({ PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", SWIPEDECK_DATA_DIR: dir, SWIPEDECK_INBOX_TOKEN: TOKEN });

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Milliseconds until `pid` is gone, or null when it is still there after LIMIT_MS (then it is killed). */
async function goneAfter(pid: number): Promise<number | null> {
  const t0 = Date.now();
  while (Date.now() - t0 < LIMIT_MS) {
    if (!alive(pid)) {
      orphans.delete(pid);
      return Date.now() - t0;
    }
    await Bun.sleep(25);
  }
  process.kill(pid, "SIGKILL");
  orphans.delete(pid);
  return null;
}

/** Reads one JSON value per line. */
function jsonLines(out: { read(): Promise<{ value?: Uint8Array; done: boolean }> }): () => Promise<any> {
  const decoder = new TextDecoder();
  let buf = "";
  return async () => {
    let nl: number;
    while ((nl = buf.indexOf("\n")) < 0) {
      const { value, done } = await out.read();
      if (done) throw new Error("the bridge closed stdout");
      buf += decoder.decode(value, { stream: true });
    }
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    return JSON.parse(line);
  };
}

/** Starts the bridge directly, with this test as its client. */
function startBridge(url = base) {
  const proc = track(Bun.spawn(["bun", BRIDGE], { cwd: ROOT, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...env(), SWIPEDECK_URL: url } }));
  const out = proc.stdout.getReader();
  const write = (line: string): void => {
    proc.stdin.write(`${line}\n`);
    void proc.stdin.flush();
  };
  return {
    proc,
    out,
    write,
    send: (id: number, method: string, params: unknown = {}) => write(JSON.stringify({ jsonrpc: "2.0", id, method, params })),
    next: jsonLines(out),
  };
}

async function pendingAsk(title: string) {
  for (let i = 0; i < 500; i++) {
    const ask = app.inbox!.list().find((a) => a.title === title);
    if (ask) return ask;
    await Bun.sleep(10);
  }
  throw new Error(`no ask titled ${title}`);
}

describe("the stdio bridge ends with its client", () => {
  for (const mode of ["idle", "waiting", "server-gone"] as const) {
    test.concurrent(`host SIGKILLed (${mode})`, async () => {
      const host = track(Bun.spawn(["bun", HOST, mode, ...(mode === "server-gone" ? [] : [base])], { stdout: "pipe", stderr: "ignore", env: env() }));
      const pid = Number(new TextDecoder().decode((await host.stdout.getReader().read()).value));
      expect(pid).toBeGreaterThan(1);
      orphans.add(pid);
      if (mode === "waiting") await pendingAsk("host is waiting");
      host.kill("SIGKILL");
      await host.exited;
      expect(await goneAfter(pid)).not.toBeNull();
      if (mode === "waiting") expect((await pendingAsk("host is waiting")).status).toBe("pending");
    }, 20_000);
  }

  test.concurrent("stdin closes during ask_owner: it exits and the card stays on the deck", async () => {
    const b = startBridge();
    b.send(1, "tools/call", { name: "ask_owner", arguments: { title: "stays on the deck", timeoutSeconds: 300 } });
    const ask = await pendingAsk("stays on the deck");
    void b.proc.stdin.end();
    expect(await goneAfter(b.proc.pid)).not.toBeNull();
    expect(app.inbox!.get(ask.id)!.status).toBe("pending");
  }, 20_000);

  test.concurrent("nobody reads stdout any more, stdin still open", async () => {
    const b = startBridge();
    b.send(1, "ping");
    await b.next();
    await b.out.cancel();
    expect(await goneAfter(b.proc.pid)).not.toBeNull();
  }, 20_000);
});

describe("answers still waiting to be read when stdin closes", () => {
  /** A bridge whose stdin has already ended after 30 requests; `take()` reads what its stdout pipe holds now. */
  function closedClient(name: string) {
    const requests = join(dir, `${name}.jsonl`);
    writeFileSync(requests, Array.from({ length: 30 }, (_, id) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list" })).join("\n"));
    const fifo = join(dir, `${name}.fifo`);
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    const reader = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
    const writer = openSync(fifo, constants.O_WRONLY);
    const proc = track(Bun.spawn(["bun", BRIDGE], { cwd: ROOT, stdin: Bun.file(requests), stdout: writer, stderr: "ignore", env: { ...env(), SWIPEDECK_URL: base } }));
    closeSync(writer);
    const buf = Buffer.alloc(64 * 1024);
    const take = (): string => {
      try {
        return buf.toString("latin1", 0, readSync(reader, buf));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EAGAIN") return "";
        throw e;
      }
    };
    /** Waits until the pipe holds something, i.e. the bridge is up and writing. */
    const started = async () => {
      for (let i = 0; i < 1_000; i++) {
        const got = take();
        if (got) return got;
        await Bun.sleep(10);
      }
      throw new Error("the bridge wrote nothing");
    };
    return { proc, take, started, close: () => closeSync(reader) };
  }

  test.concurrent("a slow reader gets every one of them", async () => {
    const c = closedClient("slow");
    const t0 = Date.now();
    let text = await c.started();
    // About 700 KB at 200 KB a second: longer than the bridge waits for calls to end.
    while (c.proc.exitCode === null) {
      await Bun.sleep(Math.max(5, text.length / 200 - (Date.now() - t0)));
      text += c.take();
    }
    for (let rest = c.take(); rest; rest = c.take()) text += rest;
    c.close();
    expect(Date.now() - t0).toBeGreaterThan(2_500);
    expect(text.endsWith("\n")).toBe(true);
    expect(text.trimEnd().split("\n").map((l) => JSON.parse(l).id).sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, i) => i));
    expect(await c.proc.exited).toBe(0);
  }, 20_000);

  test.concurrent("a client that takes nothing more is not waited for", async () => {
    const c = closedClient("stuck");
    await c.started();
    expect(await goneAfter(c.proc.pid)).not.toBeNull();
    c.close();
  }, 20_000);

  test.concurrent("a client that is gone ends it at once", async () => {
    const c = closedClient("gone");
    await c.started();
    c.close();
    // Without the wait for a reader that stopped (2 s); the calls themselves have long been answered.
    const ms = await goneAfter(c.proc.pid);
    expect(ms).not.toBeNull();
    expect(ms!).toBeLessThan(1_900);
  }, 20_000);
});

describe("the stdio bridge stays while its client is there", () => {
  test.concurrent("the launcher exits first: the connected client keeps its bridge", async () => {
    // cat stands for the client: it holds the bridge's stdin, and this test feeds it through a named pipe
    // (Bun closes a child's own stdin pipe when that child exits).
    const fifo = join(dir, "client.fifo");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    const client = openSync(fifo, constants.O_RDWR);
    const script = 'cat "$2" | bun "$1" & echo "$!"; read _; exit 0';
    const sh = track(Bun.spawn(["/bin/sh", "-c", script, "sh", BRIDGE, fifo], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { ...env(), SWIPEDECK_URL: base } }));
    const next = jsonLines(sh.stdout.getReader());
    const pid = (await next()) as number;
    expect(pid).toBeGreaterThan(1);
    orphans.add(pid);
    writeSync(client, '{"jsonrpc":"2.0","id":0,"method":"ping"}\n');
    expect((await next()).id).toBe(0);
    void sh.stdin.end();
    expect(await sh.exited).toBe(0);
    await Bun.sleep(6_000);
    writeSync(client, '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
    expect((await next()).result.tools[0].name).toBe("ask_owner");
    writeSync(client, '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"ask_owner","arguments":{"title":"launcher is gone","wait":false}}}\n');
    expect((await next()).result.structuredContent.status).toBe("pending");
    closeSync(client);
    expect(await goneAfter(pid)).not.toBeNull();
  }, 20_000);

  test.concurrent("stderr closed and the server down: it goes quiet, and still answers", async () => {
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") });
    const down = `http://127.0.0.1:${probe.port}`;
    await probe.stop(true);
    const b = startBridge(down);
    const err = b.proc.stderr.getReader();
    await err.read();
    await err.cancel();
    // Each failed read of this wait writes one line to stderr.
    b.send(2, "tools/call", { name: "get_answer", arguments: { askId: "b".repeat(24), waitSeconds: 3 } });
    await Bun.sleep(1_500);
    b.send(3, "ping");
    expect((await b.next()).id).toBe(3);
    const late = await b.next();
    expect(late.id).toBe(2);
    expect(late.result.structuredContent.retryable).toBe(true);
    void b.proc.stdin.end();
    expect(await goneAfter(b.proc.pid)).not.toBeNull();
  }, 20_000);

  test.concurrent("a silent client is not a lost one", async () => {
    const b = startBridge();
    b.send(1, "ping");
    await b.next();
    await Bun.sleep(6_000);
    b.send(2, "ping");
    expect((await b.next()).id).toBe(2);
    void b.proc.stdin.end();
    expect(await b.proc.exited).toBe(0);
  }, 20_000);

  test.concurrent("an endless line is refused once and dropped; the next message works", async () => {
    const b = startBridge();
    b.write("x".repeat(9 * 1024 * 1024));
    b.send(1, "ping");
    expect(await b.next()).toMatchObject({ id: null, error: { code: -32600 } });
    expect(await b.next()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    void b.proc.stdin.end();
    expect(await b.proc.exited).toBe(0);
  }, 20_000);
});

test("a server that answers every long-poll at once is asked about once a second, not in a tight loop", async () => {
  let calls = 0;
  const ask = { id: "c".repeat(24), itemNumber: 1, status: "pending", title: "t", createdAt: Date.now() };
  const h = createMcpHandler({
    baseUrl: "http://127.0.0.1",
    readToken: () => TOKEN,
    version: "0",
    fetch: (async () => {
      calls++;
      return Response.json({ ok: true, status: "pending", ask });
    }) as unknown as typeof fetch,
  });
  const res = (await h.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_answer", arguments: { askId: ask.id, waitSeconds: 2 } } })) as any;
  expect(res.result.structuredContent.status).toBe("pending");
  expect(calls).toBeGreaterThanOrEqual(3);
  expect(calls).toBeLessThanOrEqual(5);
}, 10_000);
