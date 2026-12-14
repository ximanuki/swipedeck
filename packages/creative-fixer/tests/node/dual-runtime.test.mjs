// Zero-dependency Node.js suite (node:test + node:assert/strict) for the dual-runtime CLI.
//   node --test tests/node/dual-runtime.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { connect, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { deflateSync, gunzipSync } from "node:zlib";

const REPO = join(import.meta.dirname, "..", "..");
const CLI = join(REPO, "src", "cli.mjs");
const cli = await import(pathToFileURL(CLI).href);
const require = createRequire(import.meta.url);
const Format = require("../../public/format.js");

// ---------------------------------------------------------------- fixtures

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function makePng(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.alloc(1 + width * 3, 40);
  row[0] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const pngDataUrl = (w, h) => `data:image/png;base64,${makePng(w, h).toString("base64")}`;

/** node:http request so Host / Origin / Sec-Fetch-* are sent exactly as given. */
function send(port, path, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        headers: { host: `127.0.0.1:${port}`, ...(payload ? { "content-type": "application/json", "content-length": payload.length } : {}), ...headers },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** Raw WebSocket handshake + optional masked text frame, over node:net. */
function wsHandshake(port, path, headers, message) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let buffer = Buffer.alloc(0);
    let head = "";
    const frames = [];
    let sent = false;
    const done = () => {
      clearTimeout(timer);
      socket.destroy();
      resolve({ head, frames });
    };
    const timer = setTimeout(done, 3000);
    socket.on("connect", () => {
      const lines = [`GET ${path} HTTP/1.1`];
      if (!("Host" in headers)) lines.push(`Host: 127.0.0.1:${port}`);
      lines.push("Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version: 13");
      for (const [key, value] of Object.entries(headers)) lines.push(`${key}: ${value}`);
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    });
    socket.on("data", (data) => {
      buffer = Buffer.concat([buffer, data]);
      if (!head) {
        const end = buffer.indexOf("\r\n\r\n");
        if (end < 0) return;
        head = buffer.subarray(0, end).toString("latin1");
        buffer = buffer.subarray(end + 4);
        if (!head.startsWith("HTTP/1.1 101")) return done();
      }
      while (buffer.length >= 2 && buffer.length >= 2 + (buffer[1] & 0x7f)) {
        const length = buffer[1] & 0x7f;
        frames.push(buffer.subarray(2, 2 + length).toString("utf8"));
        buffer = buffer.subarray(2 + length);
      }
      if (message && !sent && frames.length >= 1) {
        sent = true;
        const payload = Buffer.from(message);
        const mask = Buffer.from([9, 8, 7, 6]);
        socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, Buffer.from(payload.map((b, i) => b ^ mask[i % 4]))]));
      }
      if (frames.length >= (message ? 2 : 1)) done();
    });
    socket.on("error", (error) => (head ? done() : reject(error)));
    socket.on("close", () => {
      clearTimeout(timer);
      resolve({ head, frames });
    });
  });
}

/**
 * A loopback dev server standing in for Vite / Next.js: plain HTTP via node:http, WebSocket echo
 * via a node:net front (Bun's node:http cannot write to upgraded sockets, so this works on both).
 */
async function startUpstream() {
  const seen = { posts: [], connections: 0 };
  const http = createServer((req, res) => {
    if (req.url === "/page") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "x-frame-options": "DENY",
        "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
      });
      res.end("<!doctype html><html><head><title>Up</title></head><body><button>Go</button></body></html>");
      return;
    }
    if (req.url === "/escape") {
      res.writeHead(302, { location: "https://example.com/" });
      res.end();
      return;
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.posts.push({ url: req.url, origin: req.headers.origin ?? null, token: req.headers["x-ui-fixer-token"] ?? null, body });
      res.end(`upstream ${req.method} ${req.url}`);
    });
  });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  const httpPort = http.address().port;
  const sockets = new Set();
  const front = createNetServer((socket) => {
    seen.connections++;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    let buffer = Buffer.alloc(0);
    const onData = (data) => {
      buffer = Buffer.concat([buffer, data]);
      const end = buffer.indexOf("\r\n\r\n");
      if (end < 0) return;
      socket.off("data", onData);
      const lines = buffer.subarray(0, end).toString("latin1").split("\r\n");
      const headers = Object.fromEntries(lines.slice(1).map((line) => [line.slice(0, line.indexOf(":")).trim().toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]));
      if ((headers.upgrade || "").toLowerCase() !== "websocket") {
        const inner = connect(httpPort, "127.0.0.1");
        sockets.add(inner);
        inner.on("close", () => sockets.delete(inner));
        inner.write(buffer);
        socket.pipe(inner).pipe(socket);
        inner.on("error", () => socket.destroy());
        return;
      }
      const accept = createHash("sha1").update(`${headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
      const protocol = headers["sec-websocket-protocol"];
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n` +
          (protocol ? `Sec-WebSocket-Protocol: ${protocol.split(",")[0].trim()}\r\n` : "") +
          "\r\n",
      );
      const info = Buffer.from(JSON.stringify({ path: lines[0].split(" ")[1], host: headers.host, origin: headers.origin ?? null, protocol: protocol ?? null, token: headers["x-ui-fixer-token"] ?? null }));
      socket.write(Buffer.concat([Buffer.from([0x81, info.length]), info]));
      socket.on("data", (frame) => {
        if ((frame[0] & 0x0f) !== 1) return;
        const length = frame[1] & 0x7f;
        const mask = frame.subarray(2, 6);
        const text = Buffer.from(frame.subarray(6, 6 + length).map((b, i) => b ^ mask[i % 4])).toString("utf8");
        const reply = Buffer.from(`echo:${text}`);
        socket.write(Buffer.concat([Buffer.from([0x81, reply.length]), reply]));
      });
    };
    socket.on("data", onData);
  });
  await new Promise((resolve) => front.listen(0, "127.0.0.1", resolve));
  return {
    port: front.address().port,
    seen,
    close() {
      for (const socket of sockets) socket.destroy();
      front.close();
      http.close();
      http.closeAllConnections?.();
    },
  };
}

let root;
let shots;
let studio;

before(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ui-fixer-node-")));
  shots = join(root, "shots");
  mkdirSync(shots);
  writeFileSync(join(shots, "01_main.png"), makePng(120, 80));
  writeFileSync(join(shots, "02_proto.html"), "<!doctype html><html><head><title>Proto</title></head><body><button>Save</button></body></html>");
  studio = await cli.startServer({ ...cli.parseArgs(["--dir", shots, "--out", join(root, "out"), "--no-open"]) });
});

after(async () => {
  await studio?.stop();
  rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------- tests

describe("CLI on Node", () => {
  test("--version prints 0.2.2 with zero warnings", () => {
    const result = spawnSync(process.execPath, [CLI, "--version"], { encoding: "utf8" });
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), "ui-fixer 0.2.2");
    assert.equal(result.stderr, "");
  });

  test("package metadata is pure ESM with zero dependencies", () => {
    const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
    assert.equal(pkg.type, "module");
    assert.equal(pkg.version, "0.2.2");
    assert.deepEqual(pkg.dependencies, {});
    assert.equal(pkg.bin["ui-fixer"], "./src/cli.mjs");
    assert.deepEqual(pkg.engines, { node: ">=22.18.0", bun: ">=1.1.0" });
    assert.equal(existsSync(join(REPO, "src", "cli.ts")), false);
    assert.equal(cli.VERSION, "0.2.2");
    assert.equal(cli.isSupportedNode(process.versions.node), true);
    assert.equal(cli.isSupportedNode("22.17.1"), false);
  });

  test("bad arguments exit with status 2", () => {
    const result = spawnSync(process.execPath, [CLI, "--dir", join(root, "missing")], { encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--dir is not a directory/);
  });

  test("boots a real server process and stops on SIGTERM", async () => {
    const child = spawn(process.execPath, [CLI, "--dir", shots, "--out", join(root, "proc-out"), "--no-open"], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d));
    const line = await new Promise((resolve, reject) => {
      let buffer = "";
      child.stdout.on("data", (d) => {
        buffer += d;
        if (buffer.includes("\n")) resolve(buffer.split("\n")[0]);
      });
      child.once("exit", (code) => reject(new Error(`exited ${code}: ${stderr}`)));
    });
    const match = /ui-fixer: http:\/\/127\.0\.0\.1:(\d+)\/ {2}\(preview=http:\/\/127\.0\.0\.1:(\d+) /.exec(line);
    assert.ok(match, line);
    assert.notEqual(match[1], match[2]);
    const page = await send(Number(match[1]), "/");
    assert.equal(page.status, 200);
    assert.match(page.text, /window\.__UI_FIXER__/);
    const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
    child.kill("SIGTERM");
    const result = await exited;
    assert.ok(result.code === 0 || result.signal === "SIGTERM", JSON.stringify(result));
    assert.equal(stderr, "");
  });
});

describe("2-origin isolation", () => {
  test("Studio and Preview are distinct loopback origins", async () => {
    assert.notEqual(studio.port, studio.previewPort);
    assert.equal(studio.previewOrigin, `http://127.0.0.1:${studio.previewPort}`);
    const page = await send(studio.port, "/");
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(studio.token));
    assert.ok(page.text.includes(`"previewOrigin":"${studio.previewOrigin}"`));
    assert.match(page.headers["content-security-policy"], new RegExp(`frame-src 'self' blob: ${studio.previewOrigin.replace(/\./g, "\\.")}`));
    assert.match(page.headers["content-security-policy"], /frame-ancestors 'none'/);
  });

  test("Studio never serves preview routes", async () => {
    for (const path of ["/__ui-fixer-bridge__.js", "/__ui-fixer__/local/02_proto.html", "/local/02_proto.html"]) {
      assert.equal((await send(studio.port, path)).status, 404, path);
    }
  });

  test("Preview serves prototypes with the bridge but never the Studio, its API or token", async () => {
    const listing = JSON.parse((await send(studio.port, "/api/screens")).text);
    const proto = listing.screens.find((screen) => screen.kind === "html");
    assert.equal(proto.url, "/__ui-fixer__/local/02_proto.html");
    const page = await send(studio.previewPort, proto.url);
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(`<head><script src="/__ui-fixer-bridge__.js" data-studio-origin="${studio.studioOrigin}"></script>`));
    assert.equal(page.headers["x-frame-options"], undefined);
    assert.equal(page.headers["content-security-policy"], `frame-ancestors ${studio.studioOrigin} http://localhost:${studio.port}`);
    for (const path of ["/", "/index.html", "/api/screens", "/app.js", "/api/image/dir/01_main.png"]) {
      const res = await send(studio.previewPort, path);
      assert.equal(res.status, 404, path);
      assert.ok(!res.text.includes(studio.token), path);
    }
    for (const path of ["/api/export", "/api/upload"]) {
      const res = await send(studio.previewPort, path, { method: "POST", headers: { "x-ui-fixer-token": studio.token }, body: { annotations: [] } });
      assert.equal(res.status, 404, path);
    }
    assert.equal((await send(studio.previewPort, "/__ui-fixer-bridge__.js")).status, 200);
    assert.equal((await send(studio.previewPort, "/__ui-fixer-bridge__.js", { headers: { host: `127.0.0.1:${studio.port}` } })).status, 403);
    assert.equal((await send(studio.port, "/api/screens", { headers: { host: "evil.example" } })).status, 403);
  });
});

describe("CSRF, Origin and Sec-Fetch-Site", () => {
  const upload = { name: "x.png", dataUrl: pngDataUrl(4, 4) };

  test("token is required", async () => {
    assert.equal((await send(studio.port, "/api/upload", { method: "POST", body: upload })).status, 403);
    assert.equal((await send(studio.port, "/api/upload", { method: "POST", body: upload, headers: { "x-ui-fixer-token": "nope" } })).status, 403);
  });

  test("Origin must be the Studio origin", async () => {
    for (const origin of [studio.previewOrigin, "http://evil.example", `http://127.0.0.1:${studio.port + 1}`]) {
      const res = await send(studio.port, "/api/upload", { method: "POST", body: upload, headers: { "x-ui-fixer-token": studio.token, origin } });
      assert.equal(res.status, 403, origin);
    }
  });

  test("Sec-Fetch-Site must be same-origin when present", async () => {
    for (const site of ["cross-site", "same-site"]) {
      const res = await send(studio.port, "/api/export", {
        method: "POST",
        body: { annotations: [] },
        headers: { "x-ui-fixer-token": studio.token, origin: studio.studioOrigin, "sec-fetch-site": site },
      });
      assert.equal(res.status, 403, site);
    }
    const ok = await send(studio.port, "/api/upload", {
      method: "POST",
      body: upload,
      headers: { "x-ui-fixer-token": studio.token, origin: studio.studioOrigin, "sec-fetch-site": "same-origin" },
    });
    assert.equal(ok.status, 200);
    const read = await send(studio.port, "/api/screens", { headers: { "sec-fetch-site": "same-site", "sec-fetch-mode": "cors" } });
    assert.equal(read.status, 403);
  });

  test("bodies over 256 MiB get HTTP 413", async () => {
    const raw = await new Promise((resolve, reject) => {
      const socket = connect(studio.port, "127.0.0.1", () => {
        socket.write(`POST /api/export HTTP/1.1\r\nHost: 127.0.0.1:${studio.port}\r\nContent-Length: ${300 * 1024 * 1024}\r\nX-UI-Fixer-Token: ${studio.token}\r\n\r\n{}`);
      });
      let data = "";
      socket.on("data", (d) => {
        data += d;
        if (data.includes("\r\n\r\n")) socket.destroy();
      });
      socket.on("close", () => resolve(data));
      socket.on("error", reject);
    });
    assert.match(raw, /^HTTP\/1\.1 413/);
  });
});

describe("--url proxy and WebSocket HMR relay", () => {
  let upstream;
  let relay;

  before(async () => {
    upstream = await startUpstream();
    relay = await cli.startServer({ ...cli.parseArgs(["--url", `http://localhost:${upstream.port}/`, "--out", join(root, "relay-out"), "--no-open"]) });
  });

  after(async () => {
    await relay?.stop();
    upstream?.close();
  });

  test("HTTP proxy runs on PreviewPort only and injects the bridge", async () => {
    assert.equal((await send(relay.port, "/page")).status, 404);
    const page = await send(relay.previewPort, "/page");
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(`<head><script src="/__ui-fixer-bridge__.js" data-studio-origin="${relay.studioOrigin}"></script><title>Up`));
    assert.equal(page.headers["x-frame-options"], undefined);
    assert.equal(page.headers["content-security-policy"], `default-src 'self'; frame-ancestors ${relay.studioOrigin} http://localhost:${relay.port}`);
    const posted = await send(relay.previewPort, "/api/ping", {
      method: "POST",
      body: "payload",
      headers: { origin: relay.previewOrigin, "x-ui-fixer-token": relay.token, "content-type": "text/plain" },
    });
    assert.equal(posted.text, "upstream POST /api/ping");
    assert.deepEqual(upstream.seen.posts.at(-1), { url: "/api/ping", origin: `http://localhost:${upstream.port}`, token: null, body: "payload" });
    assert.equal((await send(relay.previewPort, "/escape")).status, 403);
  });

  test("relays Vite and Next.js HMR upgrades, rewriting Host / Origin and keeping path, query and protocol", async () => {
    const vite = await wsHandshake(relay.previewPort, "/?token=v1&lang=ja", { Origin: relay.previewOrigin, "Sec-WebSocket-Protocol": "vite-hmr", "X-UI-Fixer-Token": relay.token }, "ping");
    assert.match(vite.head, /^HTTP\/1\.1 101/);
    assert.match(vite.head, /Sec-WebSocket-Protocol: vite-hmr/i);
    assert.deepEqual(JSON.parse(vite.frames[0]), {
      path: "/?token=v1&lang=ja",
      host: `localhost:${upstream.port}`,
      origin: `http://localhost:${upstream.port}`,
      protocol: "vite-hmr",
      token: null,
    });
    assert.equal(vite.frames[1], "echo:ping");
    const next = await wsHandshake(relay.previewPort, "/_next/webpack-hmr?page=%2F", { Origin: relay.previewOrigin });
    assert.equal(JSON.parse(next.frames[0]).path, "/_next/webpack-hmr?page=%2F");
  });

  test("a real WebSocket client works through the relay", { skip: typeof WebSocket !== "function" && "global WebSocket unavailable" }, async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${relay.previewPort}/_next/hmr`, ["vite-hmr"]);
    const messages = await new Promise((resolve, reject) => {
      const got = [];
      const timer = setTimeout(() => reject(new Error("no echo")), 3000);
      socket.onmessage = (event) => {
        got.push(String(event.data));
        if (got.length === 1) socket.send("hi");
        else {
          clearTimeout(timer);
          resolve(got);
        }
      };
      socket.onerror = () => reject(new Error("websocket error"));
    });
    socket.close();
    assert.equal(socket.protocol, "vite-hmr");
    assert.equal(JSON.parse(messages[0]).path, "/_next/hmr");
    assert.equal(messages[1], "echo:hi");
  });

  test("rejects foreign Host, protocol-relative paths, the Studio port and missing upstreams", async () => {
    assert.match((await wsHandshake(relay.previewPort, "/", { Host: "evil.example" })).head, /^HTTP\/1\.1 403/);
    assert.match((await wsHandshake(relay.previewPort, "//evil.example/x", {})).head, /^HTTP\/1\.1 400/);
    assert.doesNotMatch((await wsHandshake(relay.port, "/", {})).head, /^HTTP\/1\.1 101/);
    assert.match((await wsHandshake(studio.previewPort, "/", {})).head, /^HTTP\/1\.1 404/);
  });

  test("refuses foreign or duplicate Origins and malformed heads without dialing the upstream", async () => {
    const p = relay.previewPort;
    const refused = [
      ["foreign origin", { Origin: "https://evil.example" }, 403],
      ["foreign loopback port (Studio)", { Origin: `http://127.0.0.1:${relay.port}` }, 403],
      ["foreign loopback port (upstream)", { Origin: `http://localhost:${upstream.port}` }, 403],
      ["opaque origin", { Origin: "null" }, 403],
      ["duplicate origin", { Origin: relay.previewOrigin, "X-Pad": "1\r\nOrigin: https://evil.example" }, 400],
      ["duplicate identical origin", { Origin: relay.previewOrigin, "X-Pad": `1\r\nOrigin: ${relay.previewOrigin}` }, 400],
      ["bare LF", { Origin: relay.previewOrigin, "X-Pad": "a\nOrigin: https://evil.example" }, 400],
      ["bare CR", { Origin: relay.previewOrigin, "X-Pad": "a\rOrigin: https://evil.example" }, 400],
      ["NUL", { Origin: relay.previewOrigin, "X-Pad": "a\0b" }, 400],
      ["obs-fold", { Origin: relay.previewOrigin, "X-Pad": `1\r\n Host: 127.0.0.1:${p}` }, 400],
    ];
    const before = upstream.seen.connections;
    for (const [label, headers, status] of refused) {
      const result = await wsHandshake(p, "/_next/webpack-hmr?x=1", headers);
      assert.match(result.head, new RegExp(`^HTTP/1\\.1 ${status} `), label);
      assert.deepEqual(result.frames, [], label);
    }
    assert.equal(upstream.seen.connections - before, 0, "the relay must not dial the upstream for refused handshakes");

    for (const origin of [`http://127.0.0.1:${p}`, `http://localhost:${p}`]) {
      const ok = await wsHandshake(p, "/?token=abc&x=1", { Origin: origin, "Sec-WebSocket-Protocol": "vite-hmr" });
      assert.match(ok.head, /^HTTP\/1\.1 101/, origin);
      assert.match(ok.head, /Sec-WebSocket-Protocol: vite-hmr/i);
      assert.deepEqual(JSON.parse(ok.frames[0]), { path: "/?token=abc&x=1", host: `localhost:${upstream.port}`, origin: `http://localhost:${upstream.port}`, protocol: "vite-hmr", token: null });
    }
    assert.equal(upstream.seen.connections - before, 2);
  });

  test("parseRequestHead rejects bare CR / LF, NUL and obs-fold; rewriteUpgradeHead keeps foreign Origins", () => {
    for (const bad of ["GET / HTTP/1.1\r\nHost: a\nX: 1", "GET / HTTP/1.1\r\nHost: a\rX: 1", "GET / HTTP/1.1\r\nHost: a\0b", "GET / HTTP/1.1\r\nX: 1\r\n Host: evil", "GET / HTTP/1.1\r\nHost : a"]) {
      assert.equal(cli.parseRequestHead(bad), null, JSON.stringify(bad));
    }
    const head = cli.parseRequestHead("GET /hmr HTTP/1.1\r\nHost: 127.0.0.1:9\r\nOrigin: https://evil.example");
    const previews = ["http://127.0.0.1:9", "http://localhost:9"];
    assert.ok(cli.rewriteUpgradeHead(head, new URL("http://localhost:5173"), previews).includes("\r\nOrigin: https://evil.example\r\n"));
    const preview = cli.parseRequestHead("GET /hmr HTTP/1.1\r\nHost: 127.0.0.1:9\r\nOrigin: http://localhost:9");
    assert.ok(cli.rewriteUpgradeHead(preview, new URL("http://localhost:5173"), previews).includes("\r\nOrigin: http://localhost:5173\r\n"));
  });

  test("non-loopback upstreams are refused", async () => {
    for (const target of ["http://192.168.1.10:5173", "https://example.com", "http://localhost.evil.com"]) {
      assert.throws(() => cli.parseArgs(["--url", target]), cli.UsageError);
      await assert.rejects(cli.startServer({ url: target, out: join(root, "never") }), cli.UsageError);
    }
  });
});

describe("/api/export rounds", () => {
  test("archives round-001, round-002 and updates root feedback with the round", async () => {
    const out = join(root, "rounds-out");
    const exporter = await cli.startServer({ dir: shots, out, title: "Rounds" });
    const headers = { "x-ui-fixer-token": exporter.token, origin: exporter.studioOrigin, "sec-fetch-site": "same-origin" };
    try {
      const annotations = [
        { id: "a3", n: 3, screenId: "dir:01_main.png", kind: "rect", rect: [1, 2, 30, 20], motion: "opacity 180ms ease · speed=0.25x · frozen", comment: "fade" },
      ];
      const first = JSON.parse((await send(exporter.port, "/api/export", { method: "POST", headers, body: { annotations, nextN: 4, crops: { a3: pngDataUrl(4, 4) } } })).text);
      const second = JSON.parse((await send(exporter.port, "/api/export", { method: "POST", headers, body: { annotations, nextN: 4, lang: "ja" } })).text);
      assert.equal(first.round, 1);
      assert.equal(second.round, 2);
      assert.deepEqual(readdirSync(join(out, "rounds")).sort(), ["round-001", "round-002"]);
      assert.ok(statSync(join(out, "rounds", "round-001", "crops", "a3.png")).size > 0);
      const archived = JSON.parse(readFileSync(join(out, "rounds", "round-001", "feedback.json"), "utf8"));
      assert.equal(archived.round, 1);
      assert.equal(archived.annotations[0].n, 3);
      assert.equal(archived.annotations[0].motion, "opacity 180ms ease · speed=0.25x · frozen");
      const root2 = JSON.parse(readFileSync(join(out, "feedback.json"), "utf8"));
      assert.equal(root2.round, 2);
      assert.equal(root2.nextN, 4);
      assert.match(readFileSync(join(out, "feedback.md"), "utf8"), /^【UI Fixer 修正指示】\n対象: Rounds\n作成: .+\nラウンド: 2\n/);
      assert.match(readFileSync(join(out, "rounds", "round-001", "feedback.md"), "utf8"), /\nRound: 1\n[\s\S]*### #3 Area/);
    } finally {
      await exporter.stop();
    }
  });

  test("Markdown formatter adds Round only when provided", () => {
    const input = { screens: [{ id: "s", name: "s.png", width: 2, height: 2 }], annotations: [{ id: "a", n: 9, screenId: "s", kind: "pin", rect: [1, 1, 0, 0] }], createdAt: "t" };
    assert.ok(Format.buildMarkdown({ ...input, round: 7 }).includes("Created: t\nRound: 7\n"));
    assert.ok(!Format.buildMarkdown(input).includes("Round"));
    assert.ok(Format.buildMarkdown(input).includes("### #9 Pin"));
  });
});

describe("--build-static", () => {
  test("bundles everything inline with an opaque srcdoc sandbox and the inline bridge", () => {
    const target = join(root, "static", "demo.html");
    const result = spawnSync(process.execPath, [CLI, "--html", join(REPO, "examples", "demo", "02_motion_prototype.html"), "--build-static", target], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    const html = readFileSync(target, "utf8");
    assert.ok(!html.includes('src="app.js"'));
    assert.ok(!html.includes('href="style.css"'));
    assert.ok(html.includes("UIFixerFormat"));
    assert.ok(html.includes('sandbox="allow-scripts" hidden'));
    assert.ok(!html.includes("allow-same-origin allow-scripts"));
    const marker = '<script id="ui-fixer-config">window.__UI_FIXER__ = ';
    const start = html.indexOf(marker) + marker.length;
    const config = JSON.parse(html.slice(start, html.indexOf(";</script>", start)));
    assert.equal(config.mode, "static");
    assert.equal(config.staticMode, true);
    assert.equal(config.token, null);
    assert.equal(config.previewOrigin, null);
    assert.match(config.bridgeSource, /data-static-mode/);
    assert.match(config.screens[0].html, /cubic-bezier\(0\.34, 1\.56, 0\.64, 1\)/);
    assert.ok(Buffer.byteLength(html) < 300 * 1024);
  });
});

// Lists entry names of a .tgz in pure Node (ustar + pax `path`), so no external `tar` is needed.
// Git Bash's GNU tar on Windows reads `C:\...` as a remote host `C:` and exits with status 2.
function listTarGz(file) {
  const data = gunzipSync(readFileSync(file));
  const field = (block, start, length) => {
    const text = block.subarray(start, start + length).toString("utf8");
    const nul = text.indexOf("\0");
    return nul < 0 ? text : text.slice(0, nul);
  };
  const names = [];
  let paxPath = null;
  for (let offset = 0; offset + 512 <= data.length; ) {
    const header = data.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const size = parseInt(field(header, 124, 12).trim() || "0", 8);
    const type = String.fromCharCode(header[156] || 0x30);
    const body = data.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") {
      const match = body.toString("utf8").match(/(?:^|\n)\d+ path=([^\n]*)\n/);
      paxPath = match ? match[1] : null;
      continue;
    }
    if (type === "g") continue;
    const prefix = field(header, 257, 5) === "ustar" ? field(header, 345, 155) : "";
    const name = field(header, 0, 100);
    names.push(paxPath ?? (prefix ? `${prefix}/${name}` : name));
    paxPath = null;
  }
  return names;
}

// Runs a command without `shell: true` (Node 24+ emits DEP0190 for shell + args). On Windows,
// npm and the `.bin/*.cmd` shims are batch files, so they go through `cmd.exe /d /s /c "<line>"`.
function run(command, args, options = {}) {
  if (process.platform !== "win32") return spawnSync(command, args, { encoding: "utf8", ...options });
  const quote = (value) => (/[\s"&|<>^()]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  const line = [command, ...args].map(quote).join(" ");
  return spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${line}"`], { encoding: "utf8", ...options, windowsVerbatimArguments: true });
}

function runOk(command, args, options) {
  const result = run(command, args, options);
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.status, 0, `${command} ${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
  return result;
}

describe("npm pack -> npm install -> node_modules/.bin/ui-fixer", () => {
  test("the packed tarball installs and runs with zero warnings", { timeout: 180_000 }, () => {
    const work = realpathSync(mkdtempSync(join(tmpdir(), "ui-fixer-pack-")));
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    try {
      const packed = runOk(npm, ["pack", "--silent", "--pack-destination", work], { cwd: REPO }).stdout.trim().split(/\r?\n/).pop();
      const tarball = join(work, packed);
      assert.ok(existsSync(tarball), tarball);
      const listing = listTarGz(tarball);
      for (const file of ["package/src/cli.mjs", "package/public/preview-bridge.js", "package/public/package.json", "package/public/format.js", "package/adapters/playwright-elements.mjs"]) {
        assert.ok(listing.includes(file), file);
      }
      assert.ok(!listing.some((name) => name.startsWith("package/tests/")));
      const app = join(work, "app");
      mkdirSync(app);
      writeFileSync(join(app, "package.json"), JSON.stringify({ name: "smoke", private: true }));
      runOk(npm, ["install", "--no-save", "--no-audit", "--no-fund", "--ignore-scripts", tarball], { cwd: app });
      const bin = join(app, "node_modules", ".bin", process.platform === "win32" ? "ui-fixer.cmd" : "ui-fixer");
      const result = run(bin, ["--version"]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), "ui-fixer 0.2.2");
      assert.equal(result.stderr, "");
      const viaNode = spawnSync(process.execPath, [join(app, "node_modules", "ui-fixer", "src", "cli.mjs"), "--help"], { encoding: "utf8" });
      assert.equal(viaNode.status, 0);
      assert.equal(viaNode.stderr, "");
      const installed = join(app, "node_modules", "ui-fixer", "package.json");
      assert.deepEqual(JSON.parse(readFileSync(installed, "utf8")).dependencies, {});
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------- v0.2.1: Full-page live height & collapsible panels

/**
 * Evaluates self-contained helper functions copied verbatim out of a browser IIFE (public/*.js). A helper runs from
 * `function name(` to the closing brace at the same indentation (app.js indents its IIFE body, the bridge does not).
 */
function browserHelpers(rel, names) {
  const source = readFileSync(join(REPO, rel), "utf8").replace(/\r\n/g, "\n");
  const bodies = names.map((name) => {
    const found = new RegExp(`\\n( *)function ${name}\\(`).exec(source);
    assert.ok(found, name);
    const end = source.indexOf(`\n${found[1]}}\n`, found.index);
    assert.ok(end > found.index, name);
    return source.slice(found.index, end + found[1].length + 3);
  });
  return new Function(`${bodies.join("\n")}\nreturn { ${names.join(", ")} };`)();
}

describe("v0.2.1 Full-page live height on Node", () => {
  const { pinViewportUnits, docSizeDecision } = browserHelpers("public/preview-bridge.js", ["pinViewportUnits", "docSizeDecision"]);
  const { validDocSize, fitPlacement } = browserHelpers("public/app.js", ["validDocSize", "fitPlacement"]);
  const LIMITS = { max: 16384, maxSteps: 3, echoWindow: 1500 };
  const LIVE = { ...LIMITS, echoWindow: 300 }; // the shipped ECHO_WINDOW_MS

  test("viewport units are pinned to the preset viewport", () => {
    assert.equal(pinViewportUnits("min-height: 100vh", 1440, 900), "min-height: 900px");
    assert.equal(pinViewportUnits("calc(100dvh - 64px)", 390, 844), "calc(844px - 64px)");
    assert.equal(pinViewportUnits("10vmin 10vmax", 1440, 900), "90px 144px");
    assert.equal(pinViewportUnits("100vw", 1440, 900), "100vw");
  });

  test("a 100vh hero + 3,500px page settles at 4,400px and never creeps toward the cap", () => {
    let prev = { height: 4400, raw: 4400, inner: 900, baseInner: 900, k: 0, steps: 0, flow: 4400, grewAt: 0 };
    for (let i = 0; i < 20; i++) {
      const inner = prev.height;
      const decision = docSizeDecision(prev, { raw: 3500 + inner, inner, flow: 3500 + inner, dirty: false, now: 100 * (i + 1) }, LIMITS);
      assert.equal(decision.report, false);
      prev = decision.state;
    }
    assert.equal(prev.height, 4400);
    const capped = docSizeDecision({ height: 900, raw: 900, inner: 900, baseInner: 900, k: 0, steps: 0, flow: 900, grewAt: 0 }, { raw: 20000, inner: 900, flow: 20000, dirty: true, now: 1 }, LIMITS);
    assert.equal(capped.state.height, 16384);
  });

  test("an innerHeight * 0.8 hero with a 100ms ticker stops after 3 steps and stays stopped past the echo window", () => {
    let prev = { height: 4220, raw: 4220, inner: 900, baseInner: 900, k: 0, steps: 0, flow: 4220, grewAt: 0 };
    const reportedAt = [];
    for (let now = 100; now <= 20000; now += 100) {
      const inner = prev.height;
      const decision = docSizeDecision(prev, { raw: Math.round(3500 + 0.8 * inner), inner, flow: 0, dirty: true, now }, LIMITS);
      if (decision.report) reportedAt.push(now);
      prev = decision.state;
    }
    assert.equal(reportedAt.length, 3);
    assert.ok(reportedAt.every((at) => at < LIMITS.echoWindow), String(reportedAt));
    assert.equal(prev.steps, 3);
    assert.ok(prev.height < 16384, String(prev.height));
  });

  test("a spent budget absorbs the frame echo, stays silent for a ticker, and still reports later page growth", () => {
    assert.ok(readFileSync(join(REPO, "public", "preview-bridge.js"), "utf8").includes("var ECHO_WINDOW_MS = 300;"));
    for (const limits of [LIMITS, LIVE]) {
      const spent = { height: 6000, raw: 6000, inner: 5200, baseInner: 900, k: 0, steps: 3, flow: 6000, grewAt: 100 };
      const echo = docSizeDecision(spent, { raw: 6640, inner: 6000, flow: 6640, dirty: true, now: 400 }, limits);
      assert.equal(echo.report, false);
      assert.deepEqual([echo.state.steps, echo.state.height, echo.state.echo], [3, 6000, 640]);
      let prev = echo.state;
      for (let now = 500; now <= 20000; now += 100) {
        const tick = docSizeDecision(prev, { raw: 6640, inner: 6000, flow: 6640, dirty: true, now }, limits);
        assert.equal(tick.report, false, String(now));
        assert.equal(tick.rebase, false, String(now));
        prev = tick.state;
      }
      const late = docSizeDecision(prev, { raw: 7240, inner: 6000, flow: 7240, dirty: true, now: 25000 }, limits);
      assert.equal(late.report, true);
      assert.deepEqual([late.state.height, late.state.steps], [6600, 3]);
      const followed = docSizeDecision(late.state, { raw: 7720, inner: 6600, flow: 7720, dirty: true, now: 25150 }, limits);
      assert.equal(followed.report, false);
      assert.deepEqual([followed.state.height, followed.state.steps, followed.state.echo], [6600, 3, 1120]);
    }
  });

  test("ten 600px increments 350ms apart are each reported; five settle at exactly 3,900px and a later +1,500px at 5,400px (B4)", () => {
    for (const limits of [LIMITS, LIVE]) {
      let prev = { height: 1200, raw: 1200, inner: 900, baseInner: 900, k: 0, steps: 0, flow: 1200, grewAt: 0 };
      let content = 1200;
      const resizeTo = (now) => {
        const frame = prev.height;
        const resized = docSizeDecision(prev, { raw: Math.max(content, frame), inner: frame, flow: content, dirty: true, vpRead: false, now }, limits);
        assert.equal(resized.report, false);
        prev = resized.state;
      };
      resizeTo(150);
      const reports = [];
      for (let i = 1; i <= 10; i++) {
        content += 600;
        const grown = docSizeDecision(prev, { raw: content, inner: prev.inner, flow: content, dirty: true, vpRead: false, now: 350 * i }, limits);
        assert.equal(grown.report, true, String(i));
        assert.deepEqual([grown.state.height, grown.state.steps, grown.state.echo, grown.state.k], [content, 0, 0, 0], String(i));
        reports.push(grown.state.height);
        prev = grown.state;
        resizeTo(350 * i + 200);
      }
      assert.deepEqual(reports, [1800, 2400, 3000, 3600, 4200, 4800, 5400, 6000, 6600, 7200]);
      assert.deepEqual([prev.height, prev.echo, prev.k], [7200, 0, 0]);
      // Header 600 + 5 x 600 + footer 300: exactly five steps settle at 3,900px, then +1,500px -> 5,400px.
      prev = { height: 900, raw: 900, inner: 900, baseInner: 900, k: 0, steps: 0, flow: 900, grewAt: 0, echo: 0 };
      content = 900;
      let now = 0;
      const read = (inner, at) => {
        now = at;
        const decision = docSizeDecision(prev, { raw: Math.max(content, inner), inner, flow: content, dirty: true, vpRead: false, now }, limits);
        prev = decision.state;
        return decision.report;
      };
      for (let n = 1; n <= 5; n++) {
        content += 600;
        assert.equal(read(prev.inner, 350 * n), true, String(n));
        read(prev.height, 350 * n + 200);
      }
      for (let t = now + 100; t <= 7000; t += 100) assert.equal(read(prev.inner, t), false, String(t));
      assert.deepEqual([prev.height, prev.inner, prev.echo, prev.pend], [3900, 3900, 0, false]);
      content += 1500;
      assert.equal(read(prev.inner, 9000), true);
      read(prev.height, 9200);
      assert.deepEqual([prev.height, prev.inner, prev.echo], [5400, 5400, 0]);
    }
  });

  // A debounced resize handler: hero = ratio * innerHeight + 3,500px, applied `delay` ms after the
  // post-resize reading; the page reads innerHeight then (vpRead). The Studio resizes the frame to every
  // report; the bridge re-reads every 100ms. hero0 = 0 is a hidden --build-static srcdoc (innerHeight 0).
  const debouncedPage = (ratio, delay, limits, hero0 = Math.round(ratio * 900)) => {
    let hero = hero0;
    let extra = 0;
    let now = 0;
    let prev = { height: 3500 + hero, raw: 3500 + hero, inner: 900, baseInner: 900, k: 0, steps: 0, flow: 3500 + hero, grewAt: 0 };
    const reports = [];
    const read = (inner, vpRead) => {
      const content = 3500 + hero + extra;
      const decision = docSizeDecision(prev, { raw: Math.max(content, inner), inner, flow: content, dirty: true, vpRead, now }, limits);
      assert.equal(decision.rebase, false);
      if (decision.report) reports.push(decision.state.height);
      prev = decision.state;
    };
    const run = (until) => {
      while (now < until) {
        const frame = prev.height;
        if (frame === prev.inner) {
          now += 100;
          read(frame, false);
          continue;
        }
        now += 120;
        read(frame, false);
        now += delay;
        hero = Math.round(ratio * frame);
        read(frame, true);
      }
    };
    return { run, reports, state: () => prev, grow: (px) => (extra += px) };
  };

  test("a debounced innerHeight echo stops after 3 steps (0.8x at 250/500ms, 1.0x at 400ms); later page growth is reported once", () => {
    for (const limits of [LIMITS, LIVE]) {
      for (const delay of [250, 500]) {
        const page = debouncedPage(0.8, delay, limits);
        page.run(20000);
        assert.deepEqual(page.reports, [6876, 9001, 10701]);
        assert.deepEqual([page.state().height, page.state().steps, page.state().echo], [10701, 3, 1360]);
        page.grow(1500);
        page.run(30000);
        assert.deepEqual(page.reports, [6876, 9001, 10701, 12201]);
        assert.deepEqual([page.state().height, page.state().echo, page.state().pend], [12201, 2560, false]);
      }
      const whole = debouncedPage(1, 400, limits);
      whole.run(20000);
      assert.deepEqual(whole.reports, [7900, 11400, 14900]);
      assert.equal(whole.state().height, 14900);
    }
  });

  test("a hidden --build-static srcdoc (hero 0, first reading 3,500px) stops after 3 steps: 0.8x at 10,332px, 1.0x at 14,000px (B5)", () => {
    for (const limits of [LIMITS, LIVE]) {
      for (const delay of [250, 400, 500]) {
        const slow = debouncedPage(0.8, delay, limits, 0);
        slow.run(20000);
        assert.deepEqual(slow.reports, [6300, 8540, 10332]);
        assert.equal(slow.state().steps, 3);
      }
      const whole = debouncedPage(1, 400, limits, 0);
      whole.run(20000);
      assert.deepEqual(whole.reports, [7000, 10500, 14000]);
      assert.ok(whole.state().height < 16384);
    }
  });

  test("continuous growth equal to the frame expansion keeps k === 0 and 1s transitions are not clipped (N8, N8b, N11)", () => {
    const prev = { height: 3000, raw: 3000, inner: 2400, baseInner: 900, k: 0, steps: 0, flow: 3000, grewAt: 0 };
    const grown = docSizeDecision(prev, { raw: 3600, inner: 3000, flow: 3600, dirty: true, vpRead: false, now: 1200 }, LIVE);
    assert.deepEqual([grown.report, grown.state.k, grown.state.height], [true, 0, 3600]);
    // A 1s ease height transition (+1,500px, readings recorded in headless Chrome) ends at the full height.
    let state = { height: 3300, raw: 3300, inner: 3300, baseInner: 900, k: 0, steps: 0, flow: 3300, grewAt: 0 };
    const times = [820, 946, 1074, 1209, 1342, 1477, 1608, 1740, 1865, 2000];
    const offsets = [229, 613, 987, 1228, 1374, 1457, 1494, 1500, 1500, 1500];
    offsets.forEach((offset, i) => {
      state = docSizeDecision(state, { raw: 3300 + offset, inner: state.height, flow: 0, dirty: times[i] < 1700, vpRead: false, now: times[i] }, LIVE).state;
    });
    assert.deepEqual([state.height, state.k, state.echo, state.pend], [4800, 0, 0, false]);
    // Ending inside the echo window: the scheduled settle reading gives the absorbed growth back.
    state = { height: 3300, raw: 3300, inner: 3300, baseInner: 900, k: 0, steps: 0, flow: 3300, grewAt: 0 };
    for (const [now, raw] of [[820, 3529], [946, 3913], [1074, 4287], [1209, 4528], [1342, 4674], [1477, 4800]]) {
      state = docSizeDecision(state, { raw, inner: state.height, flow: raw, dirty: true, vpRead: false, now }, LIVE).state;
    }
    assert.deepEqual([state.height, state.echo, state.pend], [4528, 272, true]);
    const settled = docSizeDecision(state, { raw: 4800, inner: 4528, flow: 4800, dirty: false, vpRead: false, now: 1917 }, LIVE);
    assert.deepEqual([settled.report, settled.state.height, settled.state.echo, settled.state.pend], [true, 4800, 0, false]);
    // N8b: five such transitions in one cycle (3s apart) each reach the full height; no give-back cap.
    state = { height: 3300, raw: 3300, inner: 3300, baseInner: 900, k: 0, steps: 0, flow: 3300, grewAt: 0 };
    for (let j = 0; j < 5; j++) {
      offsets.forEach((offset, i) => {
        state = docSizeDecision(state, { raw: 3300 + 1500 * j + offset, inner: state.height, flow: 0, dirty: true, vpRead: false, now: 3000 * j + times[i] }, LIVE).state;
      });
      assert.equal(state.height, 4800 + 1500 * j, String(j));
    }
    assert.deepEqual([state.height, state.echo, state.pend], [10800, 0, false]);
    // N11: idle re-reads never set pend again, so the one-shot settle timer is not re-armed.
    for (let n = 1; n <= 10; n++) {
      const idle = docSizeDecision(state, { raw: 10800, inner: 10800, flow: 10800, dirty: false, vpRead: false, now: 16000 + 400 * n }, LIVE);
      assert.equal(idle.report, false);
      state = idle.state;
      assert.equal(state.pend, false, String(n));
    }
    const bridge = readFileSync(join(REPO, "public", "preview-bridge.js"), "utf8");
    assert.ok(bridge.includes("if (doc.last.pend && !prevPend && !decision.report) setTimeout("));
  });

  test("a vpRead absorption is given back only with vpSame (H === C), never to unrelated growth (B11); a settled hero holds flat", () => {
    const spent = { height: 3600, raw: 3600, inner: 3600, baseInner: 900, k: 0, steps: 3, flow: 3600, grewAt: 1000, echo: 0 };
    const absorbed = docSizeDecision(spent, { raw: 4200, inner: 3600, flow: 4200, dirty: true, vpRead: true, now: 1500 }, LIVE);
    assert.deepEqual([absorbed.report, absorbed.rebase, absorbed.state.height, absorbed.state.echo, absorbed.state.vpAbsAt, absorbed.state.vpPre], [false, false, 3600, 600, 1500, 0]);
    const given = docSizeDecision(absorbed.state, { raw: 4800, inner: 3600, flow: 4800, dirty: true, vpRead: false, vpSame: true, now: 1850 }, LIVE);
    assert.deepEqual([given.report, given.state.height, given.state.echo, given.state.vpAbsAt], [true, 4800, 0, 0]);
    const other = docSizeDecision(absorbed.state, { raw: 4800, inner: 3600, flow: 4800, dirty: true, vpRead: false, vpSame: false, now: 1850 }, LIVE);
    assert.deepEqual([other.report, other.state.height, other.state.echo, other.state.vpAbsAt], [true, 4200, 600, 1500]);
    // A settled 0.8x hero's absorbed 4th write (+1,360px), then one unrelated 600px block 1.0s / 1.4s later: +600px only.
    const hero = docSizeDecision({ ...spent, height: 10701, raw: 10701, inner: 10701, flow: 10701 }, { raw: 12061, inner: 10701, flow: 12061, dirty: true, vpRead: true, now: 1500 }, LIVE);
    for (const now of [2500, 2900]) {
      const block = docSizeDecision(hero.state, { raw: 12661, inner: 10701, flow: 12661, dirty: true, vpRead: false, vpSame: false, now }, LIVE);
      assert.deepEqual([now, block.report, block.state.height, block.state.echo], [now, true, 11301, 1360]);
    }
    let prev = absorbed.state;
    for (let now = 1600; now <= 3600; now += 100) {
      const tick = docSizeDecision(prev, { raw: 4200, inner: 3600, flow: 4200, dirty: false, vpRead: false, now }, LIVE);
      assert.equal(tick.report || tick.rebase, false);
      prev = tick.state;
    }
    assert.deepEqual([prev.height, prev.echo, prev.vpAbsAt], [3600, 600, 0]);
    const late = docSizeDecision(prev, { raw: 5700, inner: 3600, flow: 5700, dirty: true, vpRead: false, now: 9000 }, LIVE);
    assert.deepEqual([late.report, late.state.height, late.state.echo], [true, 5100, 600]);
  });

  // The shipped syncInner() / viewportRead() / vpEchoMatch() / onMutations() / spy() on a fake DOM and a fake
  // MutationObserver queue: a viewport read within 2s of a frame expansion is a frame echo only if the page then
  // writes a height that tracks the read value and inserts no rendered node (B7, B8, N15); idle reads force no
  // layout (N18); <html> gets no own clientHeight (N14).
  test("frame echoes need a viewport-derived height write: appends (B7) and rAF height tweens (B8) stay page growth", async () => {
    const bridge = readFileSync(join(REPO, "public", "preview-bridge.js"), "utf8").replace(/\r\n/g, "\n");
    // A one-line helper (vpClr / vpQ) ends on its own line; any other function at the next "\n}\n".
    const pick = (name) => {
      const at = bridge.indexOf(`\nfunction ${name}(`), eol = bridge.indexOf("\n", at + 1);
      return bridge.slice(at, bridge.slice(at, eol).endsWith("}") ? eol + 1 : bridge.indexOf("\n}\n", at) + 3);
    };
    const varsAt = bridge.indexOf("\nvar vpTask = false");
    const vars = bridge.slice(varsAt, bridge.indexOf("\nfunction syncInner(", varsAt));
    const env = { now: 50000, inner: 900, raw: 3500, sheets: [[".base { color: red; }"]], layouts: 0, scans: 0, queue: [] };
    const doc = { base: { mode: "full" }, last: null, observer: { takeRecords: () => env.queue.splice(0) } };
    class FakeElement {}
    Object.defineProperty(FakeElement.prototype, "clientHeight", { get() { return env.inner; }, enumerable: true, configurable: true });
    const html = new FakeElement();
    const win = {};
    Object.defineProperty(win, "innerHeight", { get() { return env.inner; }, enumerable: true, configurable: true });
    // One CSSStyleSheet object per rules array, as document.styleSheets keeps the same object for a <style> (vpSheetLen keys).
    const sheets = new WeakMap();
    const sheetOf = (rules) => {
      if (!sheets.has(rules)) sheets.set(rules, { get cssRules() { return rules.map((cssText) => ({ cssText })); } });
      return sheets.get(rules);
    };
    const h = new Function("doc", "document", "Date", "readDocHeight", "readInnerHeight", "sheetSignature", "styleSheets", "markDirty",
      `${vars}\n${["syncInner", "vpClr", "vpQ", "viewportRead", "inBand", "styleLengths", "heightStep", "cssMatchesVp", "vpEchoMatch", "eachRule", "onMutations", "spy", "resetEcho"].map(pick).join("")}
      curInner = prevInner = readInnerHeight();
      return { spy: spy, onMutations: onMutations, syncInner: syncInner, heightStep: heightStep, vpEchoMatch: vpEchoMatch,
        echoAt: function () { return vpEchoAt; }, slideAt: function () { return slideAt; }, user: function (task) { userTask = task; },
        asset: function (task) { assetTask = task; }, sameAt: function () { return vpSameAt; }, notHero: function (t) { return vpNotHero.has(t); },
        notAffine: function (t) { return vpNotAffine.has(t); }, aff: function (t) { return vpAff.get(t); }, anyTask: function () { return vpAnyTask; }, eachRule: eachRule,
        snapshot: function () { return [vpSheets, vpTexts, vpSheetLen]; }, resetEcho: resetEcho, armed: function () { return vpAt; },
        resize: function (task) { rsTask = task; } };`,
    )(doc, { documentElement: html }, { now: () => env.now }, () => (env.layouts++, { raw: env.raw, flow: env.flow ?? env.raw }), () => env.inner,
      () => env.sheets.map((rules) => rules.length).join(","), () => (env.scans++, env.sheets.map(sheetOf)), () => {});
    h.spy(FakeElement.prototype, "clientHeight", true);
    h.spy(win, "innerHeight");
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    const grow = (to, from) => {
      env.now += 30;
      if (from) {
        env.inner = from;
        h.syncInner();
      }
      env.inner = to;
      h.syncInner();
      doc.last = { raw: env.raw, flow: env.flow ?? env.raw };
    };
    const el = (style) => ({ nodeName: "DIV", getAttribute: () => style });
    const style = (now, was) => ({ type: "attributes", attributeName: "style", target: el(now), oldValue: was, addedNodes: [] });
    const append = { type: "childList", target: { nodeName: "MAIN" }, addedNodes: [{ nodeName: "DIV" }] };
    assert.deepEqual(Object.keys(html), []);
    assert.equal(Object.prototype.hasOwnProperty.call(html, "clientHeight"), false);

    // N18: no frame expansion yet -> a rAF / poll reader costs no layout.
    for (let i = 0; i < 10; i++) {
      env.now += 16;
      assert.equal(win.innerHeight + html.clientHeight, 1800);
    }
    await flush();
    assert.equal(env.layouts, 0);

    // Case 1 (B7): read, then append in the same task -> page growth, even with a hero-band height write in the
    // same batch; read, then hero write alone -> echo.
    grow(4220);
    env.now += 100;
    void win.innerHeight;
    env.queue.push(append);
    env.raw += 600;
    await flush();
    assert.equal(h.echoAt(), 0);
    env.now += 100;
    void win.innerHeight;
    env.queue.push(style("height: 3376px;", "height: 720px;"), append);
    env.raw += 3256;
    await flush();
    assert.equal(h.echoAt(), 0);
    env.now += 100;
    void win.innerHeight;
    env.queue.push(style("height: 3376px;", "height: 720px;"));
    env.raw += 2656;
    await flush();
    assert.equal(h.echoAt(), env.now);

    // Case 2 (B8): a passive reader arms the check, then a rAF slideDown grows a panel 40px per frame -> never an echo.
    const echo = h.echoAt();
    let height = 0;
    env.raw = 3900;
    grow(3900, 3300);
    while (height < 1500) {
      grow(env.inner + 300);
      env.now += 20;
      void win.innerHeight;
      await flush();
      for (let f = 0; f < 8 && height < 1500; f++) {
        const next = Math.min(1500, height + 40);
        env.now += 16;
        env.raw += next - height;
        h.onMutations([style(`height: ${next}px;`, `height: ${height}px;`)]);
        height = next;
        assert.equal(h.echoAt(), echo);
        assert.equal(h.slideAt(), env.now); // the page's own growth: a settle reading may give it back
      }
    }
    // Case 2 (B8 / B9): steps whose n / V is inside [0.35, 8.5] but are not viewport-derived -> never an echo.
    // [now, was, frame from -> to, growth]: a step share (n - o) / dV of 0.34 (< 0.35) next to n / V = 0.36; a one-shot
    // 0 -> 1,500px while the frame grew 72px ((n - o) / dV > 8.5); a masonry #grid step where both ratios are in the band
    // but 1.0 != 0.86 (not proportional) and V - n = 680 is no header offset (B10: C in [-2, 600]px).
    for (const [now, was, from, to, grew] of [["height: 1800px;", "height: 1460px;", 4000, 5000, 340], ["height: 1500px;", "height: 0px;", 3900, 3972, 1500],
      ["height: 4200px;", "height: 3600px;", 4280, 4880, 600]]) {
      grow(to, from);
      env.now += 20;
      void win.innerHeight;
      await flush();
      env.now += 300;
      env.raw += grew;
      h.onMutations([style(now, was)]);
      assert.equal(h.echoAt(), echo, now);
      assert.equal(h.heightStep(style(now, was), to, to - from), 1, now);
    }
    // N19: inherited enumerable keys are never read as lengths; N20: CSS-in-JS rules with fixed heights are not echoes.
    Object.prototype["--x"] = 42.2;
    try {
      assert.equal(h.heightStep(style("color: red;", "color: blue;"), 4220, 5), 0);
    } finally {
      delete Object.prototype["--x"];
    }
    env.sheets[0].push(".panel.open { height: 1800px; }");
    assert.equal(h.vpEchoMatch([{ type: "attributes", attributeName: "class", target: el(""), oldValue: "", addedNodes: [] }], 2100, 600, 600, "1"), false);
    env.sheets[0].push(".hero.t2 { height: 5501px; }");
    assert.equal(h.vpEchoMatch([{ type: "attributes", attributeName: "class", target: el(""), oldValue: "", addedNodes: [] }], 6876, 2656, 2125, "1"), true);
    env.sheets = [[".base { color: red; }"]];
    // B10(a): r x V - C heroes (a header offset C) are echoes; spacers (C = 680 / -600), 3,000px chunks (C = 3,300) and a
    // mixed-case spacer (N23: keys are lower-cased) are not. A 1px rounding step on a small frame step stays proportional.
    for (const [now, was, V, dV, want] of [["height: 4160px;", "height: 780px;", 4280, 3380, 2], ["height: 3600px;", "height: 500px;", 4000, 3100, 2],
      ["height: 9800px;", "height: 6700px;", 10200, 3100, 2], ["min-height: 12900px;", "min-height: 9800px;", 13300, 3100, 2],
      ["height: 5301px;", "height: 3176px;", 6876, 2656, 2], ["height: 8000px;", "height: 7968px;", 10000, 41, 2],
      ["height: 4200px;", "height: 3600px;", 4880, 600, 1], ["HEIGHT: 4200px;", "height: 3600px;", 4880, 600, 1],
      ["height: 4200px;", "height: 3600px;", 3600, 600, 1], ["height: 2700px;", "height: 2400px;", 6000, 300, 1]]) {
      assert.equal(h.heightStep(style(now, was), V, dV), want, `${now} <- ${was} at ${V} / ${dV}`);
    }
    // B10(a): an img.onload write (masonry, V - 300) never confirms an echo; the same write from a timer does.
    grow(2700, 2100);
    env.now += 20;
    const assetLayouts = env.layouts, assetArmed = h.armed();
    h.asset(true);
    void win.innerHeight;
    await flush();
    assert.deepEqual([env.layouts, h.armed()], [assetLayouts, assetArmed]); // assetRead: an img load task arms nothing
    h.asset(false);
    void win.innerHeight;
    await flush();
    env.now += 350;
    env.raw += 600;
    h.asset(true);
    h.onMutations([style("height: 2400px;", "height: 1800px;")]);
    h.asset(false);
    assert.notEqual(h.echoAt(), env.now);
    h.onMutations([style("height: 2400px;", "height: 1800px;")]);
    assert.equal(h.echoAt(), env.now);
    // B10(b) / N21: rule texts new since the read are inspected wherever they were inserted: mid-sheet (index 1 of 3), or in
    // a sheet whose index a prepended <style> shifted. Rules that existed at the read are not.
    const cls = [{ type: "attributes", attributeName: "class", target: el(""), oldValue: "", addedNodes: [] }];
    const since = (sheets) => {
      h.resetEcho(); // a fresh configuration drops the cached rule texts (N25)
      env.sheets = sheets;
      grow(6876, 4220);
      env.now += 20;
      void win.innerHeight;
      return h.snapshot();
    };
    let [sig, texts] = since([[".a { color: red; }", ".b { color: blue; }"]]);
    await flush();
    env.sheets[0].splice(1, 0, ".hero.t4 { height: 5501px; }");
    assert.equal(h.vpEchoMatch(cls, 6876, 2656, 2125, sig, texts), true);
    env.sheets[0].splice(1, 1, ".box.s3 { display: block; height: 1800px; }");
    assert.equal(h.vpEchoMatch(cls, 2700, 600, 600, sig, texts), false);
    [sig, texts] = since([[".a { color: red; }", ".hero.t5 { height: 5501px; }"]]);
    await flush();
    env.sheets[0].unshift(".c { color: green; }");
    assert.equal(h.vpEchoMatch(cls, 6876, 2656, 2125, sig, texts), false);
    [sig, texts] = since([[".b1 { color: red; }"], [".a1 {}", ".a2 {}", ".a3 {}", ".a4 {}", ".a5 {}"]]);
    await flush();
    env.sheets = [[".s { color: blue; }"], [".b1 { color: red; }", ".hero.t6 { height: 5501px; }"], [".a1 {}", ".a2 {}", ".a3 {}", ".a4 {}", ".a5 {}"]];
    assert.equal(h.vpEchoMatch(cls, 6876, 2656, 2125, sig, texts), true);
    // B10(b) residual: a hero rule at index 300 of a 400-rule sheet is read (no 256-rule cap); a fixed-height one is not an echo.
    const sheet400 = Array.from({ length: 400 }, (_, i) => `.r${i} { color: red; }`);
    [sig, texts] = since([sheet400.slice()]);
    await flush();
    assert.equal(texts.size, 400);
    env.sheets[0].splice(300, 0, ".hero.t7 { height: 5501px; }");
    assert.equal(h.vpEchoMatch(cls, 6876, 2656, 2125, sig, texts), true);
    env.sheets[0].splice(300, 1, ".box.s9 { display: block; height: 1800px; }");
    assert.equal(h.vpEchoMatch(cls, 2700, 600, 600, sig, texts), false);
    // eachRuleNoCap: a 4,100-rule sheet is read up to 4,096 rules + the last; a rule inserted past the cap is unreadable, so
    // the capped sheet's count change confirms an echo only when dRaw / dV is in the band.
    [sig, texts] = since([Array.from({ length: 4100 }, (_, i) => `.r${i} { color: red; }`)]);
    await flush();
    assert.equal(texts.size, 4097);
    // N25: further hot reads with an unchanged signature reuse the snapshot (no rule scan).
    const scans = env.scans;
    for (let i = 0; i < 5; i++) {
      env.now += 16;
      void win.innerHeight;
      await flush();
    }
    assert.equal(env.scans, scans);
    assert.equal(h.snapshot()[1], texts);
    let lens = h.snapshot()[2];
    env.sheets[0].splice(4097, 0, ".x { color: blue; }");
    assert.equal(h.vpEchoMatch(cls, 6876, 2656, 2125, sig, texts, lens), true);
    assert.equal(h.vpEchoMatch(cls, 6876, 2656, 60, sig, texts, lens), false);
    // B15: a 4,097-rule sheet is read whole (nothing skipped, not capped); lengths keep the count and the texts at
    // min(n, 4,096) - 1, n - 2 and n - 1.
    const rules = (n) => Array.from({ length: n }, (_, i) => `.z${i} { color: red; }`);
    const box = ".box.s3 { display: block; height: 1800px; }", heroRule = ".hero.t1 { height: 5501px; }";
    const reads = () => { const seen = []; const capped = h.eachRule((t) => seen.push(t), lens); return { seen, capped }; };
    [sig, texts, lens] = since([rules(4097), [".a { color: red; }"]]);
    await flush();
    assert.deepEqual([texts.size, lens.get(sheetOf(env.sheets[0])), lens.get(sheetOf(env.sheets[1]))],
      [4098, { n: 4097, m: ".z4095 { color: red; }", u: ".z4095 { color: red; }", t: ".z4096 { color: red; }" }, { n: 1, m: ".a { color: red; }", u: undefined, t: ".a { color: red; }" }]);
    assert.ok(!h.eachRule(() => {}));
    env.sheets[1].push(box); // CSSJS_PAGE: a fixed-height CSS-in-JS rule
    assert.equal(h.vpEchoMatch(cls, 2700, 600, 600, sig, texts, lens), false);
    assert.equal(h.vpEchoMatch(cls, 2700, 600, 600, sig, texts), false);
    assert.deepEqual(reads(), { seen: [".a { color: red; }", box], capped: undefined }); // the unchanged sheet is not read again
    // B17: the 4,097-rule sheet itself grows to 4,098 by a pure append: rules 0..4,095 and the new rule are read, not capped.
    [sig, texts, lens] = since([rules(4097)]);
    await flush();
    env.sheets[0].push(box);
    assert.deepEqual([reads().seen.length, reads().capped], [4097, undefined]);
    assert.deepEqual([2700, 600, 600, 2700, 600, 480, 6876, 2656, 2125].reduce((out, x, i, a) => i % 3 ? out : [...out, h.vpEchoMatch(cls, x, a[i + 1], a[i + 2], sig, texts, lens)], []), [false, false, false]);
    // A rule inserted into the skipped slot (splice at 4,096 of 4,097, 4,097 of 4,098, 4,098 of 4,100): capped, an echo only
    // when dRaw / dV is in the band.
    for (const [n, at] of [[4097, 4096], [4098, 4097], [4100, 4098]]) {
      [sig, texts, lens] = since([rules(n)]);
      await flush();
      env.sheets[0].splice(at, 0, ".x { color: blue; }");
      assert.deepEqual([n, reads().capped, h.vpEchoMatch(cls, 6876, 2656, 2125, sig, texts, lens), h.vpEchoMatch(cls, 6876, 2656, 60, sig, texts, lens)], [n, n, true, false]);
    }
    // B17: a 5,000-rule CSS-in-JS sheet appending fixed-height rules is read as rules 0..4,095 + the new tail (not capped):
    // page growth at dRaw / dV 1.0 and 0.8; an appended hero rule is still found.
    [sig, texts, lens] = since([rules(5000)]);
    await flush();
    assert.deepEqual(lens.get(sheetOf(env.sheets[0])), { n: 5000, m: ".z4095 { color: red; }", u: ".z4998 { color: red; }", t: ".z4999 { color: red; }" });
    env.sheets[0].push(box);
    let r = reads();
    assert.deepEqual([r.seen.length, r.seen[4095], r.seen[4096], r.capped], [4097, ".z4095 { color: red; }", box, undefined]);
    assert.equal(h.vpEchoMatch(cls, 2700, 600, 600, sig, texts, lens), false);
    assert.equal(h.vpEchoMatch(cls, 2700, 600, 480, sig, texts, lens), false);
    env.sheets[0].push(heroRule);
    assert.equal(h.vpEchoMatch(cls, 6876, 2656, 2125, sig, texts, lens), true);
    // 4,096 -> 4,097 -> 4,098 by pure appends of fixed-height rules: page growth at every step; a 2-rule append whose
    // first rule (index 4,096) is a hero is an echo.
    [sig, texts, lens] = since([rules(4096)]);
    await flush();
    env.sheets[0].push(box);
    assert.deepEqual([h.vpEchoMatch(cls, 2700, 600, 600, sig, texts, lens), reads().capped], [false, undefined]);
    env.sheets[0].push(".box.s4 { display: block; height: 2400px; }");
    assert.deepEqual([h.vpEchoMatch(cls, 3300, 600, 600, sig, texts, lens), reads().capped, reads().seen.length], [false, undefined, 4098]);
    [sig, texts, lens] = since([rules(4096)]);
    await flush();
    env.sheets[0].push(heroRule, ".dummy { color: red; }");
    assert.deepEqual([h.vpEchoMatch(cls, 6876, 2656, 2125, sig, texts, lens), reads().capped], [true, undefined]);
    // A prefix shift (rule 0 deleted, a rule inserted at 4,097, one appended): rule 4,999 is unchanged, rule 4,095 moved: capped.
    [sig, texts, lens] = since([rules(5000)]);
    await flush();
    env.sheets[0].splice(0, 1);
    env.sheets[0].splice(4097, 0, ".x { color: blue; }");
    env.sheets[0].push(".dummy { color: red; }");
    assert.deepEqual([env.sheets[0][4999], reads().capped], [".z4999 { color: red; }", 5000]);
    assert.deepEqual([h.vpEchoMatch(cls, 6876, 2656, 2125, sig, texts, lens), h.vpEchoMatch(cls, 6876, 2656, 60, sig, texts, lens)], [true, false]);
    // N32: identical last two rules make the tail text ambiguous (recorded as 0): the sheet is capped. 5,000 identical rules
    // with a hero inserted at index 100: the head that is read again holds it.
    const same = () => Array.from({ length: 5000 }, () => ".z { color: red; }");
    [sig, texts, lens] = since([same()]);
    await flush();
    assert.deepEqual(lens.get(sheetOf(env.sheets[0])), { n: 5000, m: ".z { color: red; }", u: ".z { color: red; }", t: 0 });
    env.sheets[0].splice(100, 0, heroRule);
    assert.deepEqual([h.vpEchoMatch(cls, 6876, 2656, 2125, sig, texts, lens), reads().capped], [true, 5000]);
    // dup_all / dup_tail (rule 4,999 a copy of rule 4,998): a hero inserted at 4,500 is skipped: capped (rules 0..4,095 and
    // the last are read), an echo only in the band.
    const dupTail = rules(5000);
    dupTail[4999] = dupTail[4998];
    for (const [name, sheet] of [["dup_all", same()], ["dup_tail", dupTail]]) {
      [sig, texts, lens] = since([sheet.slice()]);
      await flush();
      assert.equal(lens.get(sheetOf(env.sheets[0])).t, 0, name);
      env.sheets[0].splice(4500, 0, heroRule);
      r = reads();
      assert.deepEqual([r.capped, r.seen.length, r.seen[4095], r.seen[4096]], [5000, 4097, sheet[4095], sheet[4999]], name);
      assert.deepEqual([h.vpEchoMatch(cls, 6876, 2656, 2125, sig, texts, lens), h.vpEchoMatch(cls, 6876, 2656, 60, sig, texts, lens)], [true, false], name);
    }
    // An alternating tail (..., .z4996, A, B, A): a 2-rule insertion at 4,500 keeps A at 4,999 but moves .z4996 onto 4,998:
    // capped, an echo in the band. A pure append keeps both texts: head + tail, page growth.
    const alt = rules(5000);
    alt[4997] = alt[4999] = ".ta { color: red; }";
    alt[4998] = ".tb { color: red; }";
    [sig, texts, lens] = since([alt.slice()]);
    await flush();
    assert.deepEqual([lens.get(sheetOf(env.sheets[0])).u, lens.get(sheetOf(env.sheets[0])).t], [".tb { color: red; }", ".ta { color: red; }"]);
    env.sheets[0].splice(4500, 0, heroRule, ".dummy { color: red; }");
    assert.deepEqual([reads().capped, h.vpEchoMatch(cls, 6876, 2656, 2125, sig, texts, lens), h.vpEchoMatch(cls, 6876, 2656, 60, sig, texts, lens)], [5001, true, false]);
    [sig, texts, lens] = since([alt.slice()]);
    await flush();
    env.sheets[0].push(box);
    r = reads();
    assert.deepEqual([r.capped, r.seen.length, r.seen[4096], h.vpEchoMatch(cls, 2700, 600, 600, sig, texts, lens)], [undefined, 4097, box, false]);
    // A sheet under 4,096 rules growing past 4,097 by a pure append (4,000 -> 4,200) is read whole, not capped.
    [sig, texts, lens] = since([rules(4000)]);
    await flush();
    env.sheets[0].push(...rules(4200).slice(4000));
    assert.deepEqual([reads().capped, reads().seen.length, h.vpEchoMatch(cls, 2700, 600, 600, sig, texts, lens)], [undefined, 4200, false]);
    // A pure append of more than 4,096 rules at once (5,000 -> 9,097) is capped; 4,096 rules (-> 9,096) are read.
    [sig, texts, lens] = since([rules(5000)]);
    await flush();
    env.sheets[0].push(...rules(9097).slice(5000));
    assert.deepEqual([reads().capped, h.vpEchoMatch(cls, 6876, 2656, 2125, sig, texts, lens), h.vpEchoMatch(cls, 6876, 2656, 60, sig, texts, lens)], [9096, true, false]);
    [sig, texts, lens] = since([rules(5000)]);
    await flush();
    env.sheets[0].push(...rules(9096).slice(5000));
    assert.deepEqual([reads().capped, reads().seen.length, h.vpEchoMatch(cls, 2700, 600, 600, sig, texts, lens)], [undefined, 8192, false]);
    // B15: an unchanged 5,000-rule static sheet (capped) is not read again while the CSS-in-JS sheet grows: a fixed-height
    // rule stays page growth; a viewport-proportional one in the small sheet is still found.
    [sig, texts, lens] = since([rules(5000), [".a { color: red; }"]]);
    await flush();
    assert.deepEqual([texts.size, lens.get(sheetOf(env.sheets[0])).n, lens.get(sheetOf(env.sheets[1])).n], [4098, 5000, 1]);
    env.sheets[1].push(box);
    assert.deepEqual(reads().seen, [".a { color: red; }", box]);
    assert.equal(h.vpEchoMatch(cls, 2700, 600, 600, sig, texts, lens), false);
    assert.equal(h.vpEchoMatch(cls, 6876, 2656, 2125, sig, texts, lens), false);
    env.sheets[1].push(heroRule);
    assert.equal(h.vpEchoMatch(cls, 6876, 2656, 2125, sig, texts, lens), true);
    h.resetEcho();
    assert.deepEqual(h.snapshot().slice(1), [null, null]);
    env.sheets = [[".base { color: red; }"]];
    // B11: after the absorbed echo of an H === C spacer, the same element's next step (no frame expansion) sets vpSame
    // and leaves the hero set; another element's growth does not.
    const node = (css) => { const t = { nodeName: "DIV", css }; t.getAttribute = () => t.css; return t; };
    const write = (t, css) => { const was = t.css; t.css = css; return { ...style(css, was), target: t }; };
    const spacer = node("height: 3000px;"), other = node("height: 600px;");
    env.raw = 3600;
    grow(3600, 3000);
    env.now += 20;
    void win.innerHeight;
    await flush();
    env.now += 330;
    env.raw += 600;
    h.onMutations([write(spacer, "height: 3600px;")]);
    assert.equal(h.echoAt(), env.now);
    doc.last = { raw: env.raw, vpAbsAt: env.now + 120 };
    env.now += 220;
    h.onMutations([write(other, "height: 1200px;")]);
    assert.deepEqual([h.sameAt(), h.notHero(other)], [0, false]);
    env.now += 250;
    env.raw += 600;
    h.onMutations([write(spacer, "height: 4200px;")]);
    assert.deepEqual([h.sameAt(), h.notHero(spacer)], [env.now, true]);
    spacer.css = "height: 4800px;";
    assert.equal(h.heightStep({ type: "attributes", attributeName: "style", target: spacer, oldValue: "height: 4200px;", addedNodes: [] }, 4800, 600), 1);
    // A debounced hero writes once after two 600px frame steps: measured from its last echo's frame height (10,701px).
    const hero = node("height: 7201px;");
    env.raw = 10701;
    grow(10701, 9001);
    env.now += 20;
    void win.innerHeight;
    await flush();
    env.now += 400;
    env.raw += 1360;
    h.onMutations([write(hero, "height: 8561px;")]);
    assert.equal(h.echoAt(), env.now);
    const heroAbsorbedAt = env.now + 120;
    grow(11301);
    grow(11901);
    doc.last.vpAbsAt = heroAbsorbedAt; // grow() replaced doc.last
    env.now += 520;
    const slide = h.slideAt();
    h.onMutations([write(hero, "height: 9521px;")]);
    assert.deepEqual([h.slideAt(), h.notHero(hero)], [slide, false]);
    // The spacer stays out of the hero set once another element owns vpEchoEl; the hero's own non-viewport growth after
    // frame expansions (11,901 -> 13,101px) is page growth (slideAt), not vpSame.
    spacer.css = "height: 4800px;";
    assert.equal(h.heightStep({ type: "attributes", attributeName: "style", target: spacer, oldValue: "height: 4200px;", addedNodes: [] }, 4800, 600), 1);
    grow(12501);
    grow(13101);
    doc.last.vpAbsAt = heroAbsorbedAt;
    env.now += 100;
    h.onMutations([write(hero, "height: 10521px;")]);
    assert.deepEqual([h.slideAt(), h.notHero(hero)], [env.now, false]);
    // B12: a first inline height after a small frame step (900 -> 1,000px) is not an echo; after a step >= V / 2 (B5) it is.
    assert.equal(h.heightStep(style("height: 600px;", "height: 0px;"), 1000, 100), 1);
    assert.equal(h.heightStep(style("height: 600px;", null), 1200, 300), 1);
    assert.equal(h.heightStep(style("height: 3376px;", "height: 0px;"), 4220, 3320), 2);
    // B12 / B19: 2s after the last frame expansion, a write with no viewport read in its task (a timer masonry or spacer; the
    // resize / rAF / poll reader read in an earlier task) drops the affine hero shape for good, without a layout: its later
    // steps are page growth whether equal (600 x 5, V - 300) or growing (600 ... 1,000 and 600 ... 800 by 50).
    const rec = (t, was) => ({ type: "attributes", attributeName: "style", target: t, oldValue: was, addedNodes: [] });
    const to = (t, css, was) => { t.css = css; return rec(t, was); };
    env.now += 2100;
    doc.last = { raw: 900, flow: 900 };
    for (const steps of [[600, 600, 600, 600, 600], [600, 700, 800, 900, 1000], [600, 650, 700, 750, 800]]) {
      const grid = node(null);
      void win.innerHeight; // a rAF / poll read
      await flush();
      const layouts0 = env.layouts;
      h.onMutations([write(grid, `height: ${steps[0]}px;`)]);
      assert.deepEqual([h.notAffine(grid), h.notHero(grid), env.layouts], [true, false, layouts0], String(steps));
      let y = steps[0];
      for (let k = 1; k < steps.length; k++) {
        const from = y;
        y += steps[k];
        assert.equal(h.heightStep(to(grid, `height: ${y}px;`, `height: ${from}px;`), 900 + from, steps[k - 1]), 1, `${steps} ${y}`);
        assert.equal(h.heightStep(to(node(null), `height: ${y}px;`, `height: ${from}px;`), 900 + from, steps[k - 1]), 2, `${steps} ${y}`);
      }
    }
    // B14 / B16 / B18: a hero that reads innerHeight and writes innerHeight - C in the same task (a late empty banner next to
    // `.rest{height:100vh}` or 1,200px of content) keeps the affine shape: the flag holds for one microtask, not two.
    const late = node(null);
    void win.innerHeight;
    assert.equal(h.anyTask(), 1);
    h.onMutations([write(late, "height: 500px;")]);
    assert.deepEqual([h.notAffine(late), h.notHero(late)], [false, false]);
    await Promise.resolve();
    assert.equal(h.anyTask(), 1);
    await Promise.resolve();
    assert.equal(h.anyTask(), 0);
    assert.equal(h.heightStep(to(late, "height: 1000px;", "height: 500px;"), 1400, 500), 2);
    // A read inside a user or an image load task arms nothing: the write in it is marked.
    for (const task of [h.user, h.asset]) {
      const box = node(null);
      task(true);
      void win.innerHeight;
      assert.equal(h.anyTask(), 0);
      h.onMutations([write(box, "height: 600px;")]);
      task(false);
      assert.equal(h.notAffine(box), true);
      await flush();
    }
    // Never marked: a write inside a `resize` task (a sync hero after a hidden srcdoc start), before the first measurement,
    // or within 2s of a frame expansion (a debounced hero writes 400ms after it).
    const syncHero = node("height: 0px;");
    h.resize(1);
    h.onMutations([write(syncHero, "height: 500px;")]);
    h.resize(0);
    assert.equal(h.notAffine(syncHero), false);
    doc.last = null;
    const early = node(null);
    h.onMutations([write(early, "height: 600px;")]);
    assert.equal(h.notAffine(early), false);
    const panel = node("height: 0px;");
    grow(4000, 3400);
    env.now += 1999;
    h.onMutations([write(panel, "height: 900px;")]);
    assert.equal(h.notAffine(panel), false);
    env.now += 1;
    h.onMutations([write(panel, "height: 1500px;")]);
    assert.equal(h.notAffine(panel), true);
    // B12 / B19 callback readers read in their own task, so they stay affine: an echo check records the line of their first
    // echo-like step and a later step off that line is page growth. spacer_page("callback", 600, 200): 600 -> 1,200px at V
    // 1,400 / dV 500 is r = 1.2, C = 480; 1,200 -> 1,800px at V 2,000 is 120px off.
    const spacerCb = node("height: 1200px;");
    assert.equal(h.vpEchoMatch([rec(spacerCb, "height: 600px;")], 1400, 500, 600), true);
    const line = h.aff(spacerCb);
    assert.deepEqual([line.v, line.dv, Math.round(line.r * 1e6) / 1e6, Math.round(line.c * 1e3) / 1e3], [1400, 500, 1.2, 480]);
    assert.equal(h.heightStep(to(spacerCb, "height: 1800px;", "height: 1200px;"), 2000, 600, 1), 1);
    assert.equal(h.aff(spacerCb), line);
    // B19 callback masonry 600 ... 800 by 50 (4.17px off > 2 + 650 / 600) and 600 ... 1,000 (16.7px off > 2 + 700 / 600).
    for (const [o, n, V, dV, n3, V3, dV3] of [[600, 1250, 1500, 600, 1950, 2150, 650], [600, 1300, 1500, 600, 2100, 2200, 700]]) {
      const grid = node(null);
      assert.equal(h.heightStep(to(grid, `height: ${n}px;`, `height: ${o}px;`), V, dV, 1), 2, `${n}`);
      assert.deepEqual([h.aff(grid).v, h.aff(grid).dv], [V, dV]);
      assert.equal(h.heightStep(to(grid, `height: ${n3}px;`, `height: ${n}px;`), V3, dV3, 1), 1, `${n3}`);
      assert.equal(h.heightStep(to(node(null), `height: ${n3}px;`, `height: ${n}px;`), V3, dV3, 1), 2, `${n3}`);
    }
    // round(0.77 x V) - 200 stays within its rounding: 3.2px off the 1,025px line at V 2,500, inside 2 + 1,475 / 125.
    const round = node(null);
    assert.equal(h.heightStep(to(round, "height: 589px;", "height: 493px;"), 1025, 125, 1), 2);
    const first = h.aff(round);
    for (const [o, n, V, dV] of [[589, 878, 1400, 375], [878, 1263, 1900, 500], [1263, 1725, 2500, 600]]) {
      assert.equal(h.heightStep(to(round, `height: ${n}px;`, `height: ${o}px;`), V, dV, 1), 2, `${n}`);
      assert.equal(h.aff(round), first);
    }
    assert.ok(Math.abs(first.r * 2500 - first.c - 1725) > 2);
    // The first line is kept: 2px off at step 3, 6px off at step 4 (> 2 + 1,000 / 500): page growth.
    const drift = node(null);
    assert.equal(h.heightStep(to(drift, "height: 1100px;", "height: 600px;"), 1500, 500, 1), 2);
    const anchor = h.aff(drift);
    assert.equal(h.heightStep(to(drift, "height: 1602px;", "height: 1100px;"), 2000, 500, 1), 2);
    assert.equal(h.aff(drift), anchor);
    assert.equal(h.heightStep(to(drift, "height: 2106px;", "height: 1602px;"), 2500, 500, 1), 1);
    // Only an echo check records (rec); a hidden-start first write (o = 0) and a proportional 0.8x hero record nothing.
    const plain = node(null), hidden = node(null), prop = node(null);
    assert.equal(h.heightStep(to(plain, "height: 1000px;", "height: 500px;"), 1400, 500), 2);
    assert.equal(h.heightStep(to(hidden, "height: 1000px;", null), 1400, 900, 1), 2);
    assert.equal(h.heightStep(to(prop, "height: 1200px;", "height: 720px;"), 1500, 600, 1), 2);
    assert.deepEqual([h.aff(plain), h.aff(hidden), h.aff(prop)], [undefined, undefined, undefined]);
    // configureDoc / measureDoc(reset) drop the marks, the lines and the flag.
    void win.innerHeight;
    assert.equal(h.anyTask(), 1);
    h.resetEcho();
    assert.deepEqual([h.notAffine(panel), h.aff(spacerCb), h.aff(drift), h.anyTask()], [false, undefined, undefined, 0]);
    await flush();
    // Case 2 (N15): a hero that captured innerHeight in `resize` writes 400ms later, while the user clicks -> echo.
    for (const [now, was] of [["height: 5501px;", "height: 3376px;"], ["--vh: 68.76px;", "--vh: 42.2px;"]]) {
      grow(6876, 4220);
      env.now += 20;
      void win.innerHeight;
      await flush();
      h.user(true); // a click task comes and goes
      h.user(false);
      env.now += 400;
      env.raw += 2125;
      h.onMutations([style(now, was)]);
      assert.equal(h.echoAt(), env.now, now);
    }
    // N18: 2s after the last expansion the same reader is free again.
    const layouts = env.layouts;
    env.now += 2100;
    void win.innerHeight;
    await flush();
    assert.equal(env.layouts, layouts);
    // A page that breaks Promise.prototype.then: the read still returns, and the same-task flag is not left set (idle
    // writes are still marked).
    const then = Promise.prototype.then;
    Promise.prototype.then = function () { throw new Error("tampered"); };
    try {
      assert.equal(win.innerHeight, env.inner);
    } finally {
      Promise.prototype.then = then;
    }
    assert.equal(h.anyTask(), 0);
    assert.ok(bridge.includes("doc.observer = new MutationObserver(onMutations);"));
    assert.ok(bridge.includes("attributes: true, attributeOldValue: true"));
    assert.ok(bridge.includes("var vpRead = vpEchoAt > doc.vpSeen && now - vpEchoAt < 1500, vpSame = !vpRead && vpSameAt > doc.vpSeen && now - vpSameAt < 1500;"));
    assert.ok(bridge.includes("vpRead: vpRead, vpSame: vpSame, now: now }"));
    assert.ok(bridge.includes('if (e.target.nodeName === "IMG") { assetTask = true; setTimeout(function () { assetTask = false; }); }'));
    assert.ok(!bridge.includes("viewportReadAt") && !bridge.includes("resizeVpAt"));
  });

  test("stale, Fixed-mode or wrong-width reports are dropped; Fit Width top-aligns tall pages", () => {
    const screen = { heightMode: "full", presetWidth: 390, presetHeight: 844 };
    assert.equal(validDocSize({ width: 390, height: 8985, seq: 7 }, screen, 7, 16384), 8985);
    assert.equal(validDocSize({ width: 390, height: 8985, seq: 6 }, screen, 7, 16384), null);
    assert.equal(validDocSize({ width: 390, height: 8985, seq: 7 }, { ...screen, heightMode: "fixed" }, 7, 16384), null);
    assert.equal(validDocSize({ width: 1440, height: 8985, seq: 7 }, screen, 7, 16384), null);
    assert.deepEqual(fitPlacement(1440, 5990, 920, 803), { zoom: (920 - 96) / 1440, panX: 48, panY: 48 });
  });

  test("the Studio ships the height toggle, collapse controls and the ui-fixer:panels key", () => {
    const html = readFileSync(join(REPO, "public", "index.html"), "utf8");
    const app = readFileSync(join(REPO, "public", "app.js"), "utf8");
    for (const id of ["liveHeightMode", "collapseLeftBtn", "collapseRightBtn", "expandLeftBtn", "expandRightBtn", "stageAnnCount", "stageQuickExport"]) {
      assert.ok(html.includes(`id="${id}"`), id);
    }
    assert.ok(app.includes('var PANELS_KEY = "ui-fixer:panels";'));
  });
});

describe("v0.2.1 /api/export with measured live screen sizes on Node", () => {
  test("sanitizeScreenSizes ignores images and unknown ids and rejects malformed sizes", () => {
    const screens = [{ id: "dir:page.html", kind: "html" }, { id: "dir:shot.png", kind: "image" }];
    assert.deepEqual(cli.sanitizeScreenSizes(undefined, screens), {});
    assert.deepEqual(cli.sanitizeScreenSizes({ "dir:page.html": { width: 820, height: 6451 }, "dir:shot.png": "x", "dir:gone.html": [] }, screens), {
      "dir:page.html": { width: 820, height: 6451 },
    });
    for (const bad of [[], "x", { "dir:page.html": { width: 1440, height: 99999 } }, { "dir:page.html": { width: 0, height: 900 } }, { "dir:page.html": { width: 1440, height: 900.25 } }]) {
      assert.throws(() => cli.sanitizeScreenSizes(bad, screens), (error) => error instanceof cli.PathError && error.status === 400);
    }
  });

  test("feedback.json, the round archive and feedback.md carry the Full-page height; images keep their file size", async () => {
    const caseRoot = mkdtempSync(join(tmpdir(), "ui-fixer-node-sizes-"));
    const dir = join(caseRoot, "screens");
    const out = join(caseRoot, "out");
    mkdirSync(dir);
    writeFileSync(join(dir, "page.html"), "<!doctype html><title>Tall</title><div style='height:5990px'></div>");
    writeFileSync(join(dir, "shot.png"), makePng(64, 48));
    const exporter = await cli.startServer({ dir, out, title: "Sizes" });
    const headers = { "x-ui-fixer-token": exporter.token, origin: exporter.studioOrigin, "sec-fetch-site": "same-origin" };
    const annotations = [
      { id: "a1", n: 1, screenId: "dir:page.html", kind: "rect", rect: [56, 3500, 200, 40], comment: "bottom" },
      { id: "a2", n: 2, screenId: "dir:shot.png", kind: "pin", rect: [32, 24, 0, 0], comment: "image" },
    ];
    try {
      for (const screenSizes of [{ "dir:page.html": { width: 1440, height: 99999 } }, { "dir:page.html": { width: 0, height: 5990 } }, [1440, 5990], { "dir:page.html": { width: 1440.5, height: 5990 } }]) {
        const res = await send(exporter.port, "/api/export", { method: "POST", headers, body: { annotations, screenSizes } });
        assert.equal(res.status, 400, JSON.stringify(screenSizes));
      }
      assert.equal(existsSync(join(out, "rounds", "round-001")), false);
      const res = await send(exporter.port, "/api/export", {
        method: "POST",
        headers,
        body: { annotations, screenSizes: { "dir:page.html": { width: 1440, height: 5990 }, "dir:shot.png": { width: 1440, height: 5990 } } },
      });
      assert.equal(res.status, 200);
      for (const base of [out, join(out, "rounds", "round-001")]) {
        const feedback = JSON.parse(readFileSync(join(base, "feedback.json"), "utf8"));
        const page = feedback.screens.find((screen) => screen.id === "dir:page.html");
        const shot = feedback.screens.find((screen) => screen.id === "dir:shot.png");
        assert.deepEqual([page.width, page.height], [1440, 5990]);
        assert.deepEqual([shot.width, shot.height], [64, 48]);
        const md = readFileSync(join(base, "feedback.md"), "utf8");
        assert.ok(md.includes("1440 × 5990 px)"), md);
        assert.ok(md.includes("[56, 3500, 200, 40] px / [3.89%, 58.43%, 13.89%, 0.67%]"), md);
        assert.ok(md.includes("(32, 24) px / (50%, 50%)"), md);
        const percents = [...md.matchAll(/(-?\d+(?:\.\d+)?)%/g)].map((match) => Number(match[1]));
        assert.ok(percents.length > 0 && percents.every((value) => value >= 0 && value <= 100), String(percents));
      }
    } finally {
      await exporter.stop();
      rmSync(caseRoot, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------- v0.2.2: Space hand grip & canvas annotation toggle

describe("v0.2.2 Space hand grip and canvas annotation toggle on Node", () => {
  const read = (...parts) => readFileSync(join(REPO, ...parts), "utf8").replace(/\r\n/g, "\n");
  const html = read("public", "index.html");
  const css = read("public", "style.css");
  const app = read("public", "app.js");
  const bridge = read("public", "preview-bridge.js");

  test("the toggle button ships in the compact toolbar with an SVG icon, aria-pressed=false and no emoji", () => {
    const start = html.indexOf('<div class="toolbar compact" aria-label="History"');
    const toolbar = html.slice(start, html.indexOf("</div>", start));
    const at = toolbar.indexOf('id="toggleOverlayBtn"');
    assert.ok(at > toolbar.indexOf('id="redoBtn"') && at < toolbar.indexOf('id="tabletFit"'));
    const tag = toolbar.slice(toolbar.lastIndexOf("<button", at), toolbar.indexOf("</button>", at));
    assert.ok(tag.includes('aria-pressed="false"') && tag.includes('<svg viewBox="0 0 24 24" aria-hidden="true">'));
    for (const source of [html, css, app, bridge]) assert.doesNotMatch(source, /\p{Extended_Pictographic}/u);
  });

  test("EN / JA strings and session-only hide / peek state are in the Studio", () => {
    for (const key of ["toggleOverlayHideTitle", "toggleOverlayShowTitle"]) {
      assert.equal(app.match(new RegExp(`\\b${key}:`, "g"))?.length, 2, key);
    }
    assert.ok(app.includes('toggleOverlayShowTitle: "キャンバス上の修正指示を表示 (O)"'));
    assert.ok(app.includes("hideAnnotations: false,"));
    assert.ok(app.includes("peekAnnotationId: null,"));
    assert.doesNotMatch(app, /localStorage[^\n]*hideAnnotations|hideAnnotations[^\n]*localStorage/);
    assert.doesNotMatch(app, /localStorage[^\n]*peekAnnotationId|peekAnnotationId[^\n]*localStorage/);
  });

  test("focus-only while hidden: no auto-reveal, only the edited or peeked marker is drawn", () => {
    const body = (fn) => app.slice(app.indexOf(fn), app.indexOf("\n  }\n", app.indexOf(fn)));
    assert.ok(!app.includes("setAnnotationsHidden(false)"));
    for (const fn of ["function focusAnnotation(", "function addAnnotation("]) {
      assert.ok(!body(fn).includes("setAnnotationsHidden("), fn);
    }
    assert.ok(body("function focusAnnotation(").includes("state.peekAnnotationId = state.hideAnnotations ? id : null;"));
    const render = app.slice(app.indexOf("function renderOverlay()"), app.indexOf("function drawAnnotation("));
    const hover = render.indexOf("state.hoverElement && !gesture");
    const focus = render.indexOf("var focusId = state.hideAnnotations ? ((state.popover && state.popover.id) || state.peekAnnotationId) : null;");
    const skip = render.indexOf("if (state.hideAnnotations && a.id !== focusId) return;");
    const preview = render.indexOf('gesture.type === "create"');
    assert.ok(hover >= 0 && hover < focus && focus < skip && skip < preview, `${hover} < ${focus} < ${skip} < ${preview}`);
    const open = body("function openPopover(");
    assert.ok(open.indexOf("state.popover = { id: id, isNew: isNew") < open.indexOf("if (state.hideAnnotations) renderOverlay();"));
    assert.ok(body("function savePopover(").includes("state.popover = null;\n    state.peekAnnotationId = null;"));
    const close = body("function closePopover(");
    assert.ok(close.includes("state.popover = null;\n    state.peekAnnotationId = null;"));
    assert.ok(close.includes("if (!p.isNew) {\n      if (state.hideAnnotations) renderOverlay();"));
  });

  test("the bridge relays Space down / up and O with exactly one wildcard postMessage", () => {
    assert.ok(bridge.includes('post({ type: "space", down: true });'));
    assert.ok(bridge.includes('post({ type: "space", down: false });'));
    assert.ok(bridge.includes('window.addEventListener("blur", releaseSpace);'));
    assert.ok(bridge.includes('key === "o") post({ type: "key", key: key });'));
    assert.equal(bridge.split('postMessage(message, "*")').length - 1, 1);
    assert.ok(bridge.includes("window.parent.postMessage(message, studioOrigin);"));
    assert.ok(bridge.includes("if (allowedOrigins.indexOf(event.origin) < 0) return;"));
  });

  test("CSS orders the grabbing cursor after .live-interact and makes the overlay inert under Space", () => {
    const interact = css.indexOf(".viewport.live-interact {\n  cursor: default;\n}");
    const grab = css.indexOf(".viewport.space,\n.viewport.live-interact.space,\n.viewport.panning,\n.viewport.live-interact.panning {\n  cursor: grabbing;\n}");
    assert.ok(interact > 0 && grab > interact, `${interact} < ${grab}`);
    assert.ok(css.includes(".viewport.space .overlay,\n.viewport.space .overlay * {\n  pointer-events: none;\n}"));
    assert.ok(css.includes('.overlay-toggle[aria-pressed="true"]'));
    assert.ok(css.includes("background: rgba(164, 218, 198, 0.16);"));
  });
});
