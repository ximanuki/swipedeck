// Plays an MCP host that a test kills: starts the stdio bridge on pipes and prints its pid once it is ready.
//   bun mcp-host.ts idle | waiting <SWIPEDECK_URL> | server-gone
// "server-gone" also serves the inbox from this very process, so one SIGKILL takes the client and the server
// together, like a killed test run or a machine shutting both down.

import { join, resolve } from "node:path";

const [mode, url] = process.argv.slice(2);
const ask = { id: "a".repeat(24), itemNumber: 1, status: "pending", title: "t", createdAt: Date.now() };
let waits = 0;

function serveInbox(): string {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      if (req.method === "POST") return Response.json({ ok: true, ask });
      if (req.url.includes("/wait")) {
        waits++;
        await Bun.sleep(9_000);
      }
      return Response.json({ ok: true, status: "pending", ask });
    },
  });
  return `http://127.0.0.1:${server.port}`;
}

const mcp = Bun.spawn(["bun", join(resolve(import.meta.dir, "../.."), "src/mcp/index.ts")], {
  stdin: "pipe",
  stdout: "pipe",
  stderr: "pipe",
  env: { ...process.env, SWIPEDECK_URL: url ?? serveInbox() },
});
const send = (msg: unknown): void => {
  mcp.stdin.write(JSON.stringify(msg) + "\n");
  void mcp.stdin.flush();
};
void new Response(mcp.stderr).text();
const out = mcp.stdout.getReader();
send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
await out.read();
if (mode !== "idle") {
  send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ask_owner", arguments: { title: "host is waiting", timeoutSeconds: 300 } } });
}
if (mode === "server-gone") while (waits === 0) await Bun.sleep(10);
process.stdout.write(`${mcp.pid}\n`);
void out.read();
setInterval(() => {}, 1_000);
