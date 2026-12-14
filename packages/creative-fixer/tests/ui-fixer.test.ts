import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import {
  assertSafeName,
  buildStatic,
  containedPath,
  containedSubpath,
  imageSize,
  openBrowserCommand,
  parseArgs,
  PathError,
  renderIndex,
  type RunningServer,
  adjustPreviewCsp,
  injectIntoHtml,
  isSupportedNode,
  nextRoundNumber,
  parseRequestHead,
  rewriteUpgradeHead,
  startServer,
  UsageError,
  sanitizeScreenSizes,
  validateLoopbackUrl,
  VERSION,
} from "../src/cli.mjs";
import { captureWithElements, clampFrame, extractDomElements, mapDomElement } from "../adapters/playwright-elements.mjs";
import { buildMarkdown, getTags, KIND_LABELS } from "../public/format.js";

const SCRIPT = join(import.meta.dir, "../src/cli.mjs");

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

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** A solid-color RGB PNG. */
function makePng(width: number, height: number, rgb: [number, number, number] = [20, 24, 23]): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array()),
  ]);
}

const pngDataUrl = (w: number, h: number) => `data:image/png;base64,${makePng(w, h).toString("base64")}`;

let root: string;
let dir: string;
let out: string;
let outside: string;
let server: RunningServer;
let linkCreated = false;

function trySymlinkFile(target: string, link: string): boolean {
  try {
    symlinkSync(target, link, "file");
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (process.platform === "win32" && (code === "EPERM" || code === "EACCES")) {
      return false;
    }
    throw error;
  }
}

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ui-fixer-test-")));
  dir = join(root, "shots");
  out = join(root, "session");
  outside = join(root, "outside");
  mkdirSync(dir);
  mkdirSync(outside);
  writeFileSync(join(dir, "01_main.png"), makePng(120, 80));
  writeFileSync(
    join(dir, "01_main.elements.json"),
    JSON.stringify({
      version: 1,
      image: "01_main.png",
      scale: 2,
      width: 120,
      height: 80,
      elements: [
        { id: "e1", role: "AXButton", label: "Send", identifier: "send", frame: [10, 20, 30, 12] },
        { id: "e2", role: "AXStaticText", frame: "broken" },
      ],
    }),
  );
  writeFileSync(join(dir, "02_plain.png"), makePng(64, 48));
  writeFileSync(join(dir, "notes.txt"), "not an image");
  writeFileSync(join(outside, "secret.png"), makePng(10, 10));
  linkCreated = trySymlinkFile(join(outside, "secret.png"), join(dir, "03_link.png"));
  // A previous session, to check that reloads restore it.
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, "feedback.json"),
    JSON.stringify({
      version: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      annotations: [{ id: "a1", n: 1, screenId: "dir:02_plain.png", kind: "pin", rect: [5, 6, 0, 0], comment: "old" }],
    }),
  );
  server = await startServer({ dir, out, title: "Test Fixer", port: 0, open: false, buildStatic: null, lang: "en", langExplicit: false });
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

function post(path: string, body: unknown, token: string | null = server.token, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", ...extra };
  if (token !== null) headers["x-ui-fixer-token"] = token;
  return fetch(new URL(path, server.url), { method: "POST", headers, body: JSON.stringify(body) });
}

/** fetch() normalizes `..`, so traversal attempts go through a raw socket request. */
async function rawRequest(port: number, path: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    let data = "";
    Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: {
        open(socket) {
          socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
        },
        data(_socket, chunk) {
          data += chunk.toString();
        },
        close() {
          resolve(data);
        },
        error(_socket, error) {
          reject(error);
        },
      },
    });
  });
}

async function rawGet(path: string): Promise<number> {
  const data = await rawRequest(server.port, path);
  const match = /^HTTP\/1\.1 (\d{3})/.exec(data);
  if (!match) throw new Error(`no status in ${data.slice(0, 80)}`);
  return Number(match[1]);
}

// ---------------------------------------------------------------- tests

describe("arguments", () => {
  test("defaults", () => {
    const options = parseArgs(["--dir", "/tmp/shots"]);
    expect(options.dir).toBe(resolve("/tmp/shots"));
    expect(options.out).toBe(join(resolve("/tmp/shots"), ".ui-fixer-session"));
    expect(options.title).toBe("UI Fixer");
    expect(options.port).toBe(0);
    expect(options.open).toBeNull();
    expect(options.buildStatic).toBeNull();
    expect(options.lang).toBe("en");
    expect(options.langExplicit).toBe(false);
  });

  test("all flags", () => {
    const options = parseArgs(["--dir", "a", "--out", "/tmp/o", "--title", "Fixer", "--port", "4100", "--no-open", "--build-static", "/tmp/x.html"]);
    expect(options.out).toBe(resolve("/tmp/o"));
    expect(options.title).toBe("Fixer");
    expect(options.port).toBe(4100);
    expect(options.open).toBe(false);
    expect(options.buildStatic).toBe(resolve("/tmp/x.html"));
    expect(parseArgs(["./shots"]).dir).toBe(join(process.cwd(), "shots"));
    expect(parseArgs(["--dir", "a", "--lang", "ja"]).lang).toBe("ja");
    expect(parseArgs(["--lang", "en", "a"]).langExplicit).toBe(true);
  });

  test("parses HTML, URL, and viewport inputs", () => {
    expect(parseArgs(["--dir", "/tmp/shots"]).dir).toBe(resolve("/tmp/shots"));
    expect(parseArgs(["--html", "./page.html"]).html).toBe(resolve("./page.html"));
    expect(parseArgs(["./prototype.HTM"]).html).toBe(resolve("./prototype.HTM"));
    expect(parseArgs(["./prototype.html"]).out).toBe(join(process.cwd(), ".ui-fixer-session"));
    expect(parseArgs(["HTTP://localhost:3000/app"]).url).toBe("http://localhost:3000/app");
    expect(parseArgs(["--url", "http://[::1]:3000", "--viewport", "820x1180"]).viewport).toEqual({ width: 820, height: 1180 });
    expect(parseArgs(["--viewport", "240x4096", "--url", "http://127.0.0.1"]).viewport).toEqual({ width: 240, height: 4096 });
    for (const viewport of ["239x900", "1440x4097", "a×b", "800X"]) {
      expect(() => parseArgs(["--url", "http://localhost", "--viewport", viewport])).toThrow(UsageError);
    }
    expect(() => parseArgs(["--dir", "a", "b"])).toThrow(UsageError);
    expect(() => parseArgs(["--html", "a.html", "./b.html"])).toThrow(UsageError);
    expect(() => parseArgs(["--url", "http://localhost", "http://localhost:3000"])).toThrow(UsageError);
    expect(() => parseArgs(["--url", "http://localhost", "--build-static", "out.html"])).toThrow(UsageError);
    expect(() => parseArgs(["http://localhost:3000", "--build-static", "out.html"])).toThrow(UsageError);
    expect(parseArgs(["--url", "http://localhost:3000"]).out).toBe(join(process.cwd(), ".ui-fixer-session"));
  });

  test("validates loopback URLs strictly", () => {
    expect(validateLoopbackUrl("http://localhost:3000/a").hostname).toBe("localhost");
    expect(validateLoopbackUrl("https://127.0.0.1:8080").hostname).toBe("127.0.0.1");
    expect(validateLoopbackUrl("http://[::1]:3000").hostname).toBe("[::1]");
    for (const target of [
      "http://0.0.0.0",
      "http://127.0.0.2",
      "http://169.254.169.254",
      "http://192.168.1.1",
      "http://localhost.evil.com",
      "https://user:pass@localhost",
      "file://localhost/page",
      "https://example.com",
    ]) {
      expect(() => validateLoopbackUrl(target)).toThrow(UsageError);
    }
  });

  test("rejects bad input", () => {
    expect(() => parseArgs([])).toThrow(UsageError);
    expect(() => parseArgs(["--dir"])).toThrow(UsageError);
    expect(() => parseArgs(["--dir", "a", "--port", "70000"])).toThrow(UsageError);
    expect(() => parseArgs(["--dir", "a", "--bogus"])).toThrow(UsageError);
    expect(() => parseArgs(["a", "b"])).toThrow(UsageError);
    expect(() => parseArgs(["a", "--dir", "b"])).toThrow(UsageError);
    expect(() => parseArgs(["--dir", "a", "--lang", "fr"])).toThrow(UsageError);
    expect(parseArgs(["--version"]).version).toBe(true);
    expect(parseArgs(["-v"]).version).toBe(true);
    expect(VERSION).toBe("0.2.2");
    expect(parseArgs(["--dir", "a", "--preview-port", "4101"]).previewPort).toBe(4101);
    expect(() => parseArgs(["--dir", "a", "--port", "4100", "--preview-port", "4100"])).toThrow(UsageError);
    expect(() => parseArgs(["--dir", "a", "--preview-port", "x"])).toThrow(UsageError);
  });

  test("invalid source paths exit cleanly with status 2", async () => {
    for (const args of [
      ["--dir", join(root, "missing-directory")],
      ["--html", root],
    ]) {
      const proc = Bun.spawn([process.execPath, "run", SCRIPT, ...args], { stdout: "pipe", stderr: "pipe" });
      expect(await proc.exited).toBe(2);
      expect(await new Response(proc.stderr).text()).toContain(args[0]);
    }
  });
});

describe("bilingual formatter", () => {
  const screens = [{ id: "dir:home.png", name: "home.png", width: 100, height: 50 }];
  const annotations = [
    { id: "a1", n: 1, screenId: "dir:home.png", kind: "element", rect: [10, 5, 20, 10], element: { role: "button", label: "Save" }, tags: ["Layout / Spacing"], comment: "Align the edge" },
  ];

  test("defaults to English and supports Japanese labels", () => {
    const english = buildMarkdown({ title: "Dashboard", createdAt: "2026-01-01", screens, annotations });
    expect(english).toContain("# UI Fixer Instructions");
    expect(english).toContain("Target: Dashboard");
    expect(english).toContain("Annotations: 1 across 1 screen(s)");
    expect(english).toContain("Coordinates: top-left image pixels [x, y, w, h] and % [x, y, w, h]");
    expect(english).toContain('### #1 Element — button "Save"');
    expect(english).toContain("- Bounds: [10, 5, 20, 10] px");
    expect(english).toContain("- Intent: Layout / Spacing");
    expect(english).toContain("- Note:\n  > Align the edge");
    expect(english).not.toContain("  > (no note)");

    const japanese = buildMarkdown({ lang: "ja", title: "Dashboard", screens, annotations: [{ ...annotations[0], comment: "" }] });
    expect(japanese).toContain("【UI Fixer 修正指示】");
    expect(japanese).toContain("対象: Dashboard");
    expect(japanese).toContain("### #1 要素 — button「Save」");
    expect(japanese).toContain("- 座標: [10, 5, 20, 10] px");
    expect(japanese).toContain("- 要素: role=button / label=Save");
    expect(japanese).toContain("- 意図: Layout / Spacing");
    expect(japanese).toContain("- コメント:\n  > （コメントなし）");
  });

  test("exposes the requested intent tags and bilingual kinds", () => {
    expect(getTags("en")).toEqual(["Layout / Spacing", "Size", "Color / Style", "Copy / Text", "Visual Asset", "Remove", "Motion / Timing"]);
    expect(getTags("ja")).toEqual(["位置・余白", "サイズ", "色・質感", "文言変更", "画像・素材", "削除", "動き・モーション"]);
    expect(KIND_LABELS.en).toEqual({ element: "Element", pin: "Pin", rect: "Area", square: "Square" });
    expect(KIND_LABELS.ja).toEqual({ element: "要素", pin: "ピン", rect: "範囲選択", square: "正方形" });
  });

  test("formats interactive screen kind and live selector metadata", () => {
    const markdown = buildMarkdown({
      title: "Prototype",
      lang: "en",
      screens: [{ id: "html:demo", name: "demo.html", width: 820, height: 1180, kind: "html" }],
      annotations: [{
        id: "live1",
        n: 1,
        screenId: "html:demo",
        kind: "element",
        rect: [4, 8, 120, 32],
        element: { role: "button", tag: "button", label: "Save", selector: "button.save" },
        route: "/page2?tab=overview",
        viewport: "820x1180",
      }],
    });
    expect(markdown).toContain("## demo.html — Interactive HTML");
    expect(markdown).toContain("- Element: role=button / tag=button / label=Save");
    expect(markdown).toContain("- Selector: `button.save`");
    expect(markdown).toContain("- Route: /page2?tab=overview");
    expect(markdown).toContain("- Viewport: 820x1180");
    const japanese = buildMarkdown({
      lang: "ja",
      screens: [{ id: "url:live", name: "localhost", width: 390, height: 844, kind: "url" }],
      annotations: [{ id: "a1", n: 1, screenId: "url:live", kind: "pin", rect: [1, 2, 0, 0], route: "/home", viewport: "390x844" }],
    });
    expect(japanese).toContain("localhost — ライブ URL");
    expect(japanese).toContain("- ルート: /home");
    expect(japanese).toContain("- ビューポート: 390x844");
  });

  test("formats motion timing metadata in both languages", () => {
    const annotation = {
      id: "motion1",
      n: 1,
      screenId: "html:demo",
      kind: "element",
      rect: [4, 8, 120, 32],
      motion: "transform 380ms cubic-bezier(0.34, 1.45, 0.64, 1) running 42% · speed=0.25x · frozen",
      tags: ["Motion / Timing"],
      comment: "",
    };
    const screens = [{ id: "html:demo", name: "demo.html", width: 820, height: 1180, kind: "html" }];
    expect(buildMarkdown({ screens, annotations: [annotation] })).toContain("- Motion: transform 380ms");
    const japanese = buildMarkdown({
      lang: "ja",
      screens,
      annotations: [{ ...annotation, tags: ["動き・モーション"] }],
    });
    expect(japanese).toContain("- モーション: transform 380ms");
  });
});

describe("cross-platform", () => {
  test("selects the OS browser launcher command", () => {
    const url = "http://127.0.0.1:4100/";
    expect(openBrowserCommand("darwin", url)).toEqual(["open", url]);
    expect(openBrowserCommand("linux", url)).toEqual(["xdg-open", url]);
    expect(openBrowserCommand("win32", url)).toEqual(["cmd", "/c", "start", "", url]);
    expect(openBrowserCommand("freebsd" as NodeJS.Platform, url)).toBeNull();
  });
});

describe("repository hygiene", () => {
  test("tracked and untracked text deliverables contain no emoji", () => {
    const repository = resolve(import.meta.dir, "..");
    const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
      cwd: repository,
    })
      .toString("utf8")
      .split("\0")
      .filter(Boolean);
    for (const file of files) {
      const bytes = readFileSync(join(repository, file));
      if (bytes.includes(0) || !Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes)) continue;
      expect(bytes.toString("utf8"), `${file} contains an emoji`).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });

  test("package dependencies remain empty and CLI remains executable", () => {
    const repository = resolve(import.meta.dir, "..");
    const packageJson = JSON.parse(readFileSync(join(repository, "package.json"), "utf8"));
    expect(packageJson.dependencies).toEqual({});
    expect(existsSync(join(repository, "src/cli.ts"))).toBe(false);
    expect(packageJson.type).toBe("module");
    expect(packageJson.version).toBe("0.2.2");
    expect(packageJson.bin["ui-fixer"]).toBe("./src/cli.mjs");
    expect(packageJson.engines).toEqual({ node: ">=22.18.0", bun: ">=1.1.0" });
    expect(Object.keys(packageJson.exports)).toEqual(expect.arrayContaining([".", "./format", "./adapters/playwright-elements"]));
    expect(readFileSync(SCRIPT, "utf8").replace(/\r\n/g, "\n").startsWith("#!/usr/bin/env node\n// @ts-check\n")).toBe(true);
    const indexEntry = execFileSync("git", ["ls-files", "-s", "src/cli.mjs"], { cwd: repository }).toString("utf8");
    expect(indexEntry.startsWith("100755 ")).toBe(true);
    if (process.platform !== "win32") {
      expect(statSync(SCRIPT).mode & 0o777).toBe(0o755);
    }
  });
});

describe("tool consolidation and terminology", () => {
  const repository = resolve(import.meta.dir, "..");
  const publicFiles = ["public/index.html", "public/app.js", "public/format.js", "public/style.css"];

  test("standalone Square tool button and S shortcut are removed", () => {
    const html = readFileSync(join(repository, "public/index.html"), "utf8");
    expect(html).not.toContain('data-tool="square"');
    const tools = [...html.matchAll(/data-tool="([a-z]+)"/g)].map((match) => match[1]);
    expect(new Set(tools)).toEqual(new Set(["smart", "pin", "rect", "pan"]));
    const app = readFileSync(join(repository, "public/app.js"), "utf8");
    expect(app).not.toContain('setTool("square")');
    expect(app).toContain("var square = e.shiftKey;");
    expect(app).toContain('a.kind === "square" || e.shiftKey');
  });

  test("retired Japanese terms are absent from public/ and README.ja.md", () => {
    for (const file of [...publicFiles, "README.ja.md"]) {
      const text = readFileSync(join(repository, file), "utf8");
      for (const term of ["吸着", "空中停止", "矩形"]) {
        expect(text.includes(term), `${file} still contains ${term}`).toBe(false);
      }
    }
  });

  test("legacy square annotations still export with Square labels", () => {
    const base = { title: "Legacy", screens: [{ id: "s", name: "s.png", width: 100, height: 100 }] };
    const annotations = [{ id: "a1", n: 1, screenId: "s", kind: "square", rect: [0, 0, 20, 20], tags: [], comment: "" }];
    expect(buildMarkdown({ ...base, lang: "en", annotations })).toContain("### #1 Square");
    expect(buildMarkdown({ ...base, lang: "ja", annotations })).toContain("### #1 正方形");
  });
});

describe("path containment", () => {
  test("rejects traversal and absolute names", () => {
    for (const name of ["..", "../x.png", "a/b.png", "a\\b.png", "C:foo.png", "foo.png:stream", "/etc/passwd", ".hidden.png", "x\0.png", ""]) {
      expect(() => assertSafeName(name)).toThrow();
    }
    expect(assertSafeName("01_main.png")).toBe("01_main.png");
  });

  test("rejects symlinks that leave the directory", () => {
    if (linkCreated) expect(() => containedPath(dir, "03_link.png", true)).toThrow("escapes");
    expect(containedPath(dir, "01_main.png", true)).toEndWith("01_main.png");
  });

  test("rejects dangling symlinks when resolving a write path", () => {
    const targetLink = join(out, "dangling.json");
    if (!trySymlinkFile(join(outside, "missing.png"), targetLink)) return;
    try {
      let thrown: unknown;
      try {
        containedPath(out, "dangling.json", false);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(PathError);
      expect((thrown as PathError).status).toBe(403);
    } finally {
      rmSync(targetLink);
    }
  });

  test("contains nested paths and rejects traversal or escaping symlinks", () => {
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "assets", "site.css"), "body{}");
    expect(containedSubpath(dir, "assets/site.css", true)).toBe(join(dir, "assets", "site.css"));
    for (const invalid of ["", "/etc/passwd", "../secret", "assets//site.css", "assets\\site.css", "assets/\0x"]) {
      expect(() => containedSubpath(dir, invalid, true)).toThrow();
    }
    if (linkCreated) {
      expect(() => containedSubpath(dir, "03_link.png", true)).toThrow("escapes");
    }
    const dangling = join(dir, "dangling-local.txt");
    if (trySymlinkFile(join(outside, "missing-local.txt"), dangling)) {
      try {
        expect(() => containedSubpath(dir, "dangling-local.txt", false)).toThrow("escapes");
      } finally {
        rmSync(dangling);
      }
    }
  });
});

describe("image sizes", () => {
  test("png, jpeg and webp headers", () => {
    expect(imageSize(makePng(321, 123))).toEqual({ width: 321, height: 123 });
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x02, 0x58, 0x03]);
    expect(imageSize(jpeg)).toEqual({ width: 600, height: 300 });
    const webp = new Uint8Array(30);
    webp.set(Buffer.from("RIFF"), 0);
    webp.set(Buffer.from("WEBPVP8X"), 8);
    webp.set([0x3f, 0x01, 0x00, 0xc7, 0x00, 0x00], 24); // 320 x 200
    expect(imageSize(webp)).toEqual({ width: 320, height: 200 });
    expect(imageSize(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

describe("server", () => {
  test("binds to 127.0.0.1 only", () => {
    expect(server.url).toStartWith("http://127.0.0.1:");
    expect(server.port).toBeGreaterThan(0);
  });

  test("GET / injects the config and token", async () => {
    const res = await fetch(server.url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(res.headers.get("content-security-policy")).toContain("frame-src 'self' blob:");
    const html = await res.text();
    expect(html).toContain("window.__UI_FIXER__");
    expect(html).toContain('<script id="ui-fixer-config" nonce="');
    expect(html).toContain(server.token);
    expect(html).toContain('"storageKey":"ui-fixer:session:');
    expect(html).not.toContain(out);
    expect(html).toContain("<title>Test Fixer</title>");
    expect(html).toContain('src="app.js"');
    const faviconRes = await fetch(new URL("/favicon.ico", server.url));
    expect(faviconRes.status).toBe(204);
    for (const asset of ["app.js", "style.css", "format.js"]) {
      const assetRes = await fetch(new URL(asset, server.url));
      expect(assetRes.status).toBe(200);
    }
  });

  test("rejects foreign Host headers", async () => {
    const res = await fetch(new URL("/api/screens", server.url), { headers: { host: "evil.example" } });
    expect(res.status).toBe(403);
  });

  test("GET /api/screens pairs images with elements and restores the session", async () => {
    const res = await fetch(new URL("/api/screens", server.url));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.title).toBe("Test Fixer");
    const names = data.screens.map((s: { name: string }) => s.name);
    expect(names).toEqual(["01_main.png", "02_plain.png"]);
    const main = data.screens[0];
    expect(main.id).toBe("dir:01_main.png");
    expect(main.width).toBe(120);
    expect(main.height).toBe(80);
    expect(main.elements.elements).toHaveLength(1);
    expect(main.elements.elements[0]).toMatchObject({ role: "AXButton", label: "Send", frame: [10, 20, 30, 12] });
    expect(data.screens[1].elements).toBeNull();
    expect(data.session.annotations[0].comment).toBe("old");
  });

  test("GET /api/image serves images and refuses traversal", async () => {
    const ok = await fetch(new URL("/api/image/dir/01_main.png", server.url));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await ok.arrayBuffer()).length).toBe(makePng(120, 80).length);

    expect((await fetch(new URL("/api/image/etc/01_main.png", server.url))).status).toBe(400);
    expect((await fetch(new URL("/api/image/dir/notes.txt", server.url))).status).toBe(400);
    expect((await fetch(new URL("/api/image/dir/missing.png", server.url))).status).toBe(404);
    if (linkCreated) expect((await fetch(new URL("/api/image/dir/03_link.png", server.url))).status).toBe(403);
    expect((await fetch(new URL("/api/image/dir/..%2Foutside%2Fsecret.png", server.url))).status).toBe(400);
    expect((await fetch(new URL("/api/image/dir/%2Fetc%2Fhosts.png", server.url))).status).toBe(400);
    expect((await fetch(new URL("/api/image/dir/..%2F..%2Fsession%2Ffeedback.json", server.url))).status).toBe(400);
    expect(await rawGet("/api/image/dir/../../outside/secret.png")).toBeGreaterThanOrEqual(400);
    expect(await rawGet("/api/image/upload/..%2f..%2fshots%2f01_main.png")).toBe(400);
  });

  test("POST requires the CSRF token", async () => {
    const body = { name: "x.png", dataUrl: pngDataUrl(4, 4) };
    expect((await post("/api/upload", body, null)).status).toBe(403);
    expect((await post("/api/upload", body, "wrong")).status).toBe(403);
    expect((await post("/api/export", { annotations: [] }, null)).status).toBe(403);
    expect((await post("/api/upload", body, server.token, { origin: "http://evil.example" })).status).toBe(403);
  });

  test("POST /api/upload stores the image and returns a screen", async () => {
    const res = await post("/api/upload", { name: "../../evil name.png", dataUrl: pngDataUrl(40, 30) });
    expect(res.status).toBe(200);
    const { screen } = await res.json();
    expect(screen.source).toBe("upload");
    expect(screen.width).toBe(40);
    expect(screen.height).toBe(30);
    expect(screen.name).not.toContain("/");
    expect(screen.name).not.toContain("..");
    expect(existsSync(join(out, "uploads", screen.name))).toBe(true);
    const image = await fetch(new URL(screen.url, server.url));
    expect(image.status).toBe(200);

    const listed = await (await fetch(new URL("/api/screens", server.url))).json();
    expect(listed.screens.some((s: { id: string }) => s.id === screen.id)).toBe(true);

    expect((await post("/api/upload", { name: "x.png", dataUrl: "data:text/html;base64,PGgxPg==" })).status).toBe(400);
    expect((await post("/api/upload", { name: "x.png", dataUrl: `data:image/png;base64,${Buffer.from("not a png").toString("base64")}` })).status).toBe(400);
    const tooBig = `data:image/png;base64,${"A".repeat(Math.ceil((21 * 1024 * 1024 * 4) / 3))}`;
    expect((await post("/api/upload", { name: "big.png", dataUrl: tooBig })).status).toBe(400);
  });

  test("POST /api/export writes feedback.json, feedback.md, annotated PNGs and crops", async () => {
    const annotations = [
      {
        id: "a1",
        n: 1,
        screenId: "dir:01_main.png",
        kind: "element",
        rect: [10, 20, 30, 12],
        element: { role: "AXButton", label: "Send", identifier: "send" },
        tags: ["位置・余白"],
        comment: "右へ 8px\n余白を揃える",
        route: "/settings?tab=profile",
        viewport: "820x1180",
        motion: "opacity 180ms ease running 50% · speed=0.25x · frozen",
      },
      { id: "a2", n: 2, screenId: "dir:01_main.png", kind: "square", rect: [60, 10, 40, 40], tags: [], comment: "" },
      { id: "a3", n: 3, screenId: "dir:02_plain.png", kind: "pin", rect: [32, 24, 0, 0], tags: ["削除"], comment: "消す" },
      { id: "a4", n: 4, screenId: "dir:02_plain.png", kind: "rect", rect: [0, 0, 16, 8], tags: [], comment: "色" },
    ];
    const res = await post("/api/export", {
      lang: "ja",
      annotations,
      images: { "dir:01_main.png": pngDataUrl(120, 80), "dir:02_plain.png": pngDataUrl(64, 48), "dir:../../x": pngDataUrl(2, 2) },
      crops: { a1: pngDataUrl(50, 30), a3: pngDataUrl(20, 20), "../../escape": pngDataUrl(2, 2) },
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.files.json).toBe(join(out, "feedback.json"));
    expect(data.files.markdown).toBe(join(out, "feedback.md"));

    const md = readFileSync(join(out, "feedback.md"), "utf8");
    expect(md).toBe(data.markdown);
    expect(md).toStartWith("【UI Fixer 修正指示】");
    expect(md).toContain("## 01_main.png (120 × 80 px)");
    expect(md).toContain("### #1 要素 — AXButton「Send」");
    expect(md).toContain("[10, 20, 30, 12] px / [8.33%, 25%, 25%, 15%]");
    expect(md).toContain("- 要素: role=AXButton / label=Send / identifier=send");
    expect(md).toContain("- 意図: 位置・余白");
    expect(md).toContain("- ルート: /settings?tab=profile");
    expect(md).toContain("- ビューポート: 820x1180");
    expect(md).toContain("- モーション: opacity 180ms ease running 50% · speed=0.25x · frozen");
    expect(md).toContain("  > 右へ 8px\n  > 余白を揃える");
    expect(md).toContain("### #2 正方形");
    expect(md).toContain("### #3 ピン");
    expect(md).toContain("(32, 24) px / (50%, 50%)");
    expect(md).toContain("### #4 範囲選択");
    expect(md).toContain(`焼き込み画像: ${join(out, "annotated", "01_main_annotated.png")}`);
    expect(md).toContain(`クロップ: ${join(out, "crops", "a1.png")}`);

    const json = JSON.parse(readFileSync(join(out, "feedback.json"), "utf8"));
    expect(json.annotations).toHaveLength(4);
    expect(json.annotations[0].element.label).toBe("Send");
    expect(json.annotations[0].route).toBe("/settings?tab=profile");
    expect(json.annotations[0].viewport).toBe("820x1180");
    expect(json.annotations[0].motion).toBe("opacity 180ms ease running 50% · speed=0.25x · frozen");
    expect(json.lang).toBe("ja");

    for (const file of ["annotated/01_main_annotated.png", "annotated/02_plain_annotated.png", "crops/a1.png", "crops/a3.png"]) {
      const path = join(out, file);
      expect(existsSync(path)).toBe(true);
      expect(statSync(path).size).toBeGreaterThan(0);
      expect(imageSize(readFileSync(path))).not.toBeNull();
    }
    // Unknown screens and annotation ids are ignored, never written outside.
    expect(existsSync(join(out, "crops", "escape.png"))).toBe(false);
    expect(existsSync(join(root, "escape.png"))).toBe(false);

    // The next load restores what was exported.
    const listed = await (await fetch(new URL("/api/screens", server.url))).json();
    expect(listed.session.annotations).toHaveLength(4);
  });

  test("POST /api/export validates its input", async () => {
    expect((await post("/api/export", { annotations: "nope" })).status).toBe(400);
    expect((await post("/api/export", { annotations: [{ screenId: "x", kind: "bogus", rect: [0, 0, 1, 1] }] })).status).toBe(400);
    expect((await post("/api/export", { annotations: [{ screenId: "x", kind: "rect", rect: [0, 0, "1", 1] }] })).status).toBe(400);
    const badJson = await fetch(new URL("/api/export", server.url), {
      method: "POST",
      headers: { "x-ui-fixer-token": server.token, "content-type": "application/json" },
      body: "{",
    });
    expect(badJson.status).toBe(400);
    expect((await post("/api/export", { annotations: [], lang: "fr" })).status).toBe(400);
  });

  test("POST /api/export defaults to the configured English language", async () => {
    const result = await post("/api/export", {
      annotations: [{ id: "en1", n: 1, screenId: "dir:01_main.png", kind: "pin", rect: [4, 6, 0, 0], comment: "" }],
    });
    expect(result.status).toBe(200);
    const data = await result.json();
    expect(data.markdown).toContain("# UI Fixer Instructions");
    expect(data.markdown).toContain("### #1 Pin");
    expect(data.markdown).toContain("  > (no note)");
    expect(JSON.parse(readFileSync(join(out, "feedback.json"), "utf8")).lang).toBe("en");
  });

  test("serves local HTML pages and contained relative assets on PreviewPort only", async () => {
    const htmlDir = join(root, "html-prototype");
    mkdirSync(join(htmlDir, "assets"), { recursive: true });
    mkdirSync(join(htmlDir, "looks.html"));
    writeFileSync(join(htmlDir, "index.html"), '<!doctype html><html><head><title>P</title></head><body><link rel="stylesheet" href="assets/site.css"><button>Save</button></body></html>');
    writeFileSync(join(htmlDir, "assets", "site.css"), "button{color:green}");
    const localServer = await startServer({
      ...parseArgs(["--dir", htmlDir, "--out", join(root, "html-prototype-session"), "--no-open"]),
      port: 0,
    });
    try {
      const listing = await (await fetch(new URL("/api/screens", localServer.url))).json();
      const screen = listing.screens.find((item: { kind: string }) => item.kind === "html");
      expect(screen.name).toBe("index.html");
      expect(screen.width).toBe(1440);
      expect(screen.url).toBe("/__ui-fixer__/local/index.html");
      // Studio never serves preview content.
      expect((await fetch(new URL(screen.url, localServer.url))).status).toBe(404);
      expect((await fetch(new URL("/local/index.html", localServer.url))).status).toBe(404);
      const page = await fetch(localServer.previewOrigin + screen.url);
      expect(page.status).toBe(200);
      const pageHtml = await page.text();
      expect(pageHtml).toContain("Save");
      expect(pageHtml).toContain(`<head><script src="/__ui-fixer-bridge__.js" data-studio-origin="${localServer.studioOrigin}"></script><title>`);
      expect(pageHtml).not.toContain(localServer.token);
      expect(page.headers.get("x-frame-options")).toBeNull();
      expect(page.headers.get("content-security-policy")).toBe(`frame-ancestors ${localServer.studioOrigin} http://localhost:${localServer.port}`);
      expect((await fetch(localServer.previewOrigin + "/local/index.html")).status).toBe(200);
      const css = await fetch(localServer.previewOrigin + "/__ui-fixer__/local/assets/site.css");
      expect(css.status).toBe(200);
      expect(css.headers.get("content-type")).toContain("text/css");
      expect(await css.text()).toContain("color:green");
      expect((await fetch(localServer.previewOrigin + "/__ui-fixer__/local/looks.html")).status).toBe(400);
      expect((await fetch(localServer.previewOrigin + "/__ui-fixer__/local/%2e%2e/secret.txt")).status).toBeGreaterThanOrEqual(400);
    } finally {
      await localServer.stop();
    }
  });

  test("serves an explicit HTML file outside --dir and its relative assets", async () => {
    const externalRoot = join(root, "external-prototype");
    mkdirSync(join(externalRoot, "assets"), { recursive: true });
    writeFileSync(join(externalRoot, "external.html"), '<link rel="stylesheet" href="assets/external.css"><button>External</button>');
    writeFileSync(join(externalRoot, "assets", "external.css"), "button{color:purple}");
    const localServer = await startServer({
      ...parseArgs(["--dir", dir, "--html", join(externalRoot, "external.html"), "--out", join(root, "combined-session")]),
      port: 0,
    });
    try {
      const listing = await (await fetch(new URL("/api/screens", localServer.url))).json();
      const screen = listing.screens.find((item: { id: string }) => item.id === "html:external.html");
      expect(screen).toBeDefined();
      const page = await fetch(localServer.previewOrigin + screen.url);
      const text = await page.text();
      expect(text).toContain("External");
      expect(text.startsWith('<script src="/__ui-fixer-bridge__.js"')).toBe(true);
      const css = await fetch(localServer.previewOrigin + "/__ui-fixer__/local/assets/external.css");
      expect(css.status).toBe(200);
      expect(await css.text()).toContain("color:purple");
    } finally {
      await localServer.stop();
    }
  });

  test("proxies loopback requests on PreviewPort, rewrites origin, injects the bridge, and blocks external redirects", async () => {
    let receivedOrigin: string | null = null;
    let receivedToken: string | null = null;
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/api/ping") {
          receivedOrigin = request.headers.get("origin");
          receivedToken = request.headers.get("x-ui-fixer-token");
          return Response.json({ method: request.method, body: await request.text() });
        }
        if (path === "/redirect") return new Response(null, { status: 302, headers: { location: "https://example.com/escape" } });
        if (path === "/redirect-protocol-relative") {
          return new Response(null, {
            status: 302,
            headers: { location: `http://127.0.0.1:${upstream.port}//evil.example/foo` },
          });
        }
        if (path === "/redirect-local") return new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${upstream.port}/page2?x=1` } });
        if (path === "/page2") return new Response("<!doctype html><html><head><title>Two</title></head><body><h1>Page 2</h1></body></html>", {
          headers: {
            "content-type": "text/html",
            "x-frame-options": "DENY",
            "content-security-policy": "default-src 'self'; frame-ancestors 'none'; script-src 'self'",
          },
        });
        if (path === "/strict") return new Response("<html><head></head><body>strict</body></html>", {
          headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": "script-src 'nonce-abc123' 'strict-dynamic'" },
        });
        return new Response("upstream");
      },
    });
    const proxy = await startServer({
      ...parseArgs([`--url`, `http://127.0.0.1:${upstream.port}`, "--out", join(root, "proxy-session"), "--no-open"]),
      port: 0,
    });
    try {
      expect(proxy.url).toBe(`http://127.0.0.1:${proxy.port}/`);
      expect(proxy.previewPort).not.toBe(proxy.port);
      const preview = proxy.previewOrigin;
      // Studio does not proxy anything.
      expect((await fetch(new URL("/page2", proxy.url))).status).toBe(404);
      expect((await fetch(new URL("/page2", preview), { headers: { host: "elsewhere.example" } })).status).toBe(403);
      const page = await fetch(new URL("/page2", preview));
      const pageHtml = await page.text();
      expect(pageHtml).toContain("Page 2");
      expect(pageHtml).toContain(`<head><script src="/__ui-fixer-bridge__.js" data-studio-origin="${proxy.studioOrigin}"></script><title>Two`);
      expect(pageHtml).not.toContain(proxy.token);
      expect(page.headers.get("x-frame-options")).toBeNull();
      expect(page.headers.get("content-security-policy")).toBe(`default-src 'self'; script-src 'self'; frame-ancestors ${proxy.studioOrigin} http://localhost:${proxy.port}`);
      const strict = await fetch(new URL("/strict", preview));
      expect(await strict.text()).toContain('data-studio-origin="' + proxy.studioOrigin + '" nonce="abc123"></script>');
      const localRedirect = await fetch(new URL("/redirect-local", preview), { redirect: "manual" });
      expect(localRedirect.status).toBe(302);
      expect(localRedirect.headers.get("location")).toBe("/page2?x=1");
      const postResult = await fetch(new URL("/api/ping", preview), {
        method: "POST",
        headers: {
          origin: preview,
          "x-ui-fixer-token": "never-forward",
          "content-type": "text/plain",
        },
        body: "payload",
      });
      expect(await postResult.json()).toEqual({ method: "POST", body: "payload" });
      expect(receivedOrigin).toBe(`http://127.0.0.1:${upstream.port}`);
      expect(receivedToken).toBeNull();
      const blocked = await fetch(new URL("/redirect", preview), { redirect: "manual" });
      expect(blocked.status).toBe(403);
      expect(await blocked.json()).toEqual({ error: "upstream redirect outside loopback target blocked" });
      const blockedProtocolRelative = await fetch(new URL("/redirect-protocol-relative", preview), { redirect: "manual" });
      expect(blockedProtocolRelative.status).toBe(403);
      expect(await blockedProtocolRelative.json()).toEqual({ error: "upstream redirect outside loopback target blocked" });
      let victimHit = false;
      const victim = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch() {
          victimHit = true;
          return new Response("VICTIM_SECRET");
        },
      });
      try {
        const raw = await rawRequest(proxy.previewPort, `//127.0.0.1:${victim.port}/ssrf-hit`);
        const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(raw)?.[1] || 0);
        expect(status).toBeGreaterThanOrEqual(400);
        expect(victimHit).toBe(false);
      } finally {
        victim.stop(true);
      }
      const deadUpstream = await startServer({
        ...parseArgs(["--url", "http://127.0.0.1:1", "--out", join(root, "dead-session"), "--no-open"]),
        port: 0,
      });
      try {
        expect((await fetch(new URL("/never", deadUpstream.previewOrigin))).status).toBe(502);
      } finally {
        await deadUpstream.stop();
      }
    } finally {
      await proxy.stop();
      upstream.stop(true);
    }
  });
});

describe("Playwright elements adapter", () => {
  test("clamps bounds and maps CSS pixels to screenshot pixels", () => {
    expect(clampFrame([-10, 5, 40, 30], 100, 50)).toEqual([0, 5, 30, 30]);
    expect(clampFrame([110, 0, 10, 10], 100, 50)).toBeNull();
    expect(clampFrame([0, 0, Number.NaN, 1], 100, 50)).toBeNull();
    expect(
      mapDomElement(
        { id: "save", role: "button", label: "Save", rect: [-5, 3, 20, 10] },
        { width: 200, height: 100, cssWidth: 100, cssHeight: 50 },
      ),
    ).toEqual({ id: "save", role: "button", label: "Save", frame: [0, 6, 30, 20] });
    expect(mapDomElement({ role: "button", label: "Tiny", rect: [1, 1, 0.5, 4] }, { width: 100, height: 50 })).toBeNull();
    expect(mapDomElement({ role: "button", rect: [1, 1, 8, 8] }, { width: 100, height: 50 })).toBeNull();
  });

  test("extracts visible elements and writes a version 1 companion document", async () => {
    const element = { id: "save", role: "button", label: "Save", rect: [10, 8, 40, 20], visible: true };
    const page = {
      async screenshot({ path }: { path: string }) {
        const image = Buffer.alloc(24);
        image.set([0x89, 0x50, 0x4e, 0x47], 0);
        image.writeUInt32BE(200, 16);
        image.writeUInt32BE(100, 20);
        writeFileSync(path, image);
        return image;
      },
      async evaluate(_callback: unknown, argument: unknown) {
        if (typeof argument === "boolean") {
          return { cssWidth: 100, cssHeight: 50, deviceScaleFactor: 2 };
        }
        return {
          cssWidth: 100,
          cssHeight: 50,
          deviceScaleFactor: 2,
          elements: [element, { ...element, id: "hidden", visible: false }],
        };
      },
    };
    const path = join(root, "adapter-shot.png");
    const captured = await captureWithElements(page as never, path, { fullPage: true });
    expect(captured.elementsPath).toBe(join(root, "adapter-shot.elements.json"));
    const json = JSON.parse(readFileSync(captured.elementsPath, "utf8"));
    expect(json).toMatchObject({
      version: 1,
      image: "adapter-shot.png",
      width: 200,
      height: 100,
      scale: 2,
      elements: [{ id: "save", role: "button", label: "Save", frame: [20, 16, 80, 40] }],
    });
    const extracted = await extractDomElements(
      {
        async evaluate() {
          return { cssWidth: 100, cssHeight: 50, deviceScaleFactor: 2, elements: [element] };
        },
      } as never,
      { width: 200, height: 100 },
    );
    expect(extracted.elements[0].frame).toEqual([20, 16, 80, 40]);
  });
});

describe("--build-static", () => {
  test("embeds a single HTML prototype without leaking its local path", () => {
    const prototypeDir = join(root, "static-prototype");
    mkdirSync(prototypeDir);
    const source = join(prototypeDir, "prototype.html");
    writeFileSync(source, "<!doctype html><button>Open</button>");
    const target = join(root, "prototype-static.html");
    const result = buildStatic(parseArgs(["--html", source, "--build-static", target, "--viewport", "820x1180"]));
    const html = readFileSync(target, "utf8");
    const configMarker = '<script id="ui-fixer-config">window.__UI_FIXER__ = ';
    const configStart = html.indexOf(configMarker) + configMarker.length;
    const config = JSON.parse(html.slice(configStart, html.indexOf(";</script>", configStart)));
    expect(result.screens).toBe(1);
    expect(config.screens[0]).toMatchObject({ kind: "html", html: "<!doctype html><button>Open</button>", url: "", width: 820 });
    expect(html).not.toContain(prototypeDir);
    expect(() => parseArgs(["--url", "http://localhost:3000", "--build-static", target])).toThrow(UsageError);
  });

  test("builds the self-contained motion prototype without path leaks or emoji", () => {
    const repository = resolve(import.meta.dir, "..");
    const source = join(repository, "examples", "demo", "02_motion_prototype.html");
    const target = join(root, "motion-prototype-static.html");
    const result = buildStatic(parseArgs(["--html", source, "--build-static", target]));
    const html = readFileSync(target, "utf8");
    // Self-contained HTML (Studio + bridge + page inlined): ~250 KiB at v0.2.1, ~257 KiB with the v0.2.2 Space grip /
    // annotation toggle; 300 KiB keeps headroom while still catching an accidental asset or dependency inline.
    expect(result.bytes).toBeLessThan(300 * 1024);
    expect(html).not.toContain(source);
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
    const marker = '<script id="ui-fixer-config">window.__UI_FIXER__ = ';
    const start = html.indexOf(marker) + marker.length;
    const config = JSON.parse(html.slice(start, html.indexOf(";</script>", start)));
    expect(config.screens[0].html).toContain("data-testid=\"live-status\"");
    expect(config.screens[0].html).toContain("Motion Spec");
    expect(config.screens[0].html).toContain("cubic-bezier(0.34, 1.56, 0.64, 1)");
  });

  test("embeds HTML files found in a directory alongside image data URLs", () => {
    const sourceDir = join(root, "static-dir");
    mkdirSync(sourceDir);
    writeFileSync(join(sourceDir, "01_page.htm"), "<!doctype html><h1>Directory prototype</h1>");
    writeFileSync(join(sourceDir, "02_shot.png"), makePng(8, 8));
    const target = join(root, "static-dir.html");
    buildStatic(parseArgs(["--dir", sourceDir, "--build-static", target]));
    const html = readFileSync(target, "utf8");
    const marker = '<script id="ui-fixer-config">window.__UI_FIXER__ = ';
    const start = html.indexOf(marker) + marker.length;
    const config = JSON.parse(html.slice(start, html.indexOf(";</script>", start)));
    expect(config.screens.map((screen: { kind: string }) => screen.kind)).toEqual(["image", "html"]);
    expect(config.screens[0].url).toStartWith("data:image/png;base64,");
    expect(config.screens[1]).toMatchObject({ name: "01_page.htm", html: "<!doctype html><h1>Directory prototype</h1>" });
    expect(html).not.toContain(sourceDir);
  });

  test("preserves replacement patterns in title and elements in live and static HTML", async () => {
    const patterns = ["$'", "$`", "$&", "$$"].join("|");
    const title = `Fixer ${patterns}`;
    const escapedTitle = title.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
    const label = `Label ${patterns}`;
    const value = `Value ${patterns}`;
    const config = {
      mode: "server",
      title,
      token: "test-token",
      screens: [{ elements: { elements: [{ label, value, frame: [1, 2, 3, 4] }] } }],
    };
    const liveHtml = renderIndex(config, "test-nonce", false);

    function expectSafeRenderedHtml(html: string, marker: string, expectedConfig: Record<string, unknown>) {
      expect(html.match(/<title>/g)).toHaveLength(1);
      expect(html).toContain(`<title>${escapedTitle}</title>`);
      expect(html.match(/<script\b/g)).toHaveLength(3);
      expect(html.match(/<\/script>/g)).toHaveLength(3);
      expect(html.match(/<\/body>/g)).toHaveLength(1);
      expect(html.match(/<\/html>/g)).toHaveLength(1);
      const start = html.indexOf(marker);
      expect(start).toBeGreaterThanOrEqual(0);
      const valueStart = start + marker.length;
      const end = html.indexOf(";</script>", valueStart);
      expect(end).toBeGreaterThan(valueStart);
      expect(JSON.parse(html.slice(valueStart, end))).toEqual(expectedConfig);
    }

    expectSafeRenderedHtml(liveHtml, '<script id="ui-fixer-config" nonce="test-nonce">window.__UI_FIXER__ = ', config);

    const staticDir = join(root, "patterns");
    mkdirSync(staticDir);
    writeFileSync(join(staticDir, "01_patterns.png"), makePng(8, 8));
    writeFileSync(
      join(staticDir, "01_patterns.elements.json"),
      JSON.stringify({
        version: 1,
        elements: [{ label, value, frame: [1, 2, 3, 4] }],
      }),
    );
    const target = join(root, "patterns.html");
    const proc = Bun.spawn(
      [process.execPath, "run", SCRIPT, "--dir", staticDir, "--title", title, "--build-static", target],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(await proc.exited).toBe(0);
    const staticHtml = readFileSync(target, "utf8");
    const staticConfig = JSON.parse(
      staticHtml.slice(
        staticHtml.indexOf('<script id="ui-fixer-config">window.__UI_FIXER__ = ') + '<script id="ui-fixer-config">window.__UI_FIXER__ = '.length,
        staticHtml.indexOf(";</script>", staticHtml.indexOf('<script id="ui-fixer-config">window.__UI_FIXER__ = ')),
      ),
    );
    expect(staticConfig.title).toBe(title);
    expect(staticConfig.screens[0].elements.elements[0]).toMatchObject({ label, value });
    expectSafeRenderedHtml(staticHtml, '<script id="ui-fixer-config">window.__UI_FIXER__ = ', staticConfig);
  });

  test("writes a self-contained HTML file", async () => {
    const target = join(root, "static", "fixer.html");
    const proc = Bun.spawn([process.execPath, "run", SCRIPT, "--dir", dir, "--title", "Static <Fixer>", "--build-static", target], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const code = await proc.exited;
    expect(code).toBe(0);
    const html = readFileSync(target, "utf8");
    expect(html).toContain('"mode":"static"');
    expect(html).toContain("data:image/png;base64,");
    expect(html).toContain("01_main.elements.json".replace(".elements.json", "")); // stem
    expect(html).toContain('"label":"Send"');
    expect(html).toContain("<title>Static &#60;Fixer&#62;</title>");
    expect(html).not.toContain('src="app.js"');
    expect(html).not.toContain('href="style.css"');
    expect(html).toContain("UIFixerFormat");
    expect(html).toContain("--accent");
    // The symlinked file outside --dir is not embedded.
    if (linkCreated) expect(html).not.toContain(makePng(10, 10).toString("base64"));
    // Config JSON cannot close the script element or leak local directory paths.
    expect(html).not.toContain("Static <Fixer>");
    expect(html).not.toContain(dir);
    expect(html).toContain('"storageKey":"ui-fixer:static:');
  });

  test("handles an empty screenshots directory cleanly", async () => {
    const emptyDir = join(root, "empty-shots");
    const emptyOut = join(root, "empty-session");
    mkdirSync(emptyDir, { recursive: true });
    const emptyServer = await startServer({
      dir: emptyDir,
      out: emptyOut,
      title: "Empty",
      port: 0,
      open: false,
      buildStatic: null,
      lang: "en",
      langExplicit: false,
    });
    try {
      const res = await fetch(new URL("/api/screens", emptyServer.url));
      expect(res.status).toBe(200);
      expect((await res.json()).screens).toEqual([]);
    } finally {
      await emptyServer.stop();
    }
    const target = join(root, "empty-static.html");
    const proc = Bun.spawn([process.execPath, "run", SCRIPT, "--dir", emptyDir, "--build-static", target], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await proc.exited).toBe(0);
    expect(readFileSync(target, "utf8")).toContain('"screens":[]');
  });

  test("exits non-zero without --dir", async () => {
    const proc = Bun.spawn([process.execPath, "run", SCRIPT, "--build-static", join(root, "x.html")], { stdout: "pipe", stderr: "pipe" });
    expect(await proc.exited).toBe(2);
  });
});

describe("version flags", () => {
  test("prints the package version and exits successfully", async () => {
    for (const flag of ["--version", "-v"]) {
      const proc = Bun.spawn([process.execPath, "run", SCRIPT, flag], { stdout: "pipe", stderr: "pipe" });
      const output = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      expect(output.trim()).toBe("ui-fixer 0.2.2");
    }
  });
});

describe("static assets", () => {
  test("include the responsive viewport, pan tool, tablet fit, favicon, and mobile drawer controls", () => {
    const html = readFileSync(join(import.meta.dir, "../public/index.html"), "utf8").replace(/\r\n/g, "\n");
    const css = readFileSync(join(import.meta.dir, "../public/style.css"), "utf8").replace(/\r\n/g, "\n");
    const app = readFileSync(join(import.meta.dir, "../public/app.js"), "utf8").replace(/\r\n/g, "\n");
    const bridge = readFileSync(join(import.meta.dir, "../public/preview-bridge.js"), "utf8").replace(/\r\n/g, "\n");
    expect(html).toContain('name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"');
    expect(html).toContain('rel="icon"');
    expect(html).toContain('id="tabletFit"');
    expect(html).toContain('data-tool="pan"');
    expect(html).toContain('data-drawer-open="screens"');
    expect(html).toContain('data-drawer-open="notes"');
    expect(css).toContain("height: 100dvh");
    expect(css).toContain("@media (min-width: 721px) and (max-width: 1024px)");
    expect(css).toContain("@media (max-width: 720px)");
    for (const edge of ["top", "bottom", "left", "right"]) {
      expect(css).toContain(`env(safe-area-inset-${edge})`);
    }
    expect(css).toContain("#popText");
    expect(css).toContain(".modal textarea");
    expect(css).toContain("font-size: 16px");
    expect(css).toContain("@media (pointer: coarse), (max-width: 720px)");
    expect(css).toContain(".popover kbd");
    expect(css).toContain(".icon-btn.drawer-close");
    expect(css).toContain(".icon-btn.tablet-fit");
    expect(css.indexOf(".i18n-stable {")).toBeLessThan(css.indexOf("@media"));
    expect(css).toContain(".tool.has-stable-btn");
    expect(css).toContain(".live-mode-button.has-stable-btn");
    expect(css).toContain(".live-freeze-btn.has-stable-btn");
    expect(css).toContain(".drawer-toggle.has-stable-btn");
    expect(css).toContain(".btn-content,\n.btn-sizer {");
    expect(css).toContain("content: attr(data-text);");
    expect(css).toContain(".tool [data-i18n],\n  .tool .btn-sizer");
    expect(css).not.toContain(".tool span {\n    display: none;");
    expect(css).toContain(".i18n-stable > .i18n-label {\n  display: block;\n  line-height: 1;");
    expect(css).toContain(".mode-badge {\n  display: inline-flex;");
    expect(css).toContain(".thumb .thumb-count {\n  position: absolute;");
    expect(css).toContain("grid-template-columns: 1fr 1fr");
    expect(css).toContain(".viewport-control select {\n  width: 164px;");
    expect(css).toContain("width: 174px");
    expect(css).toContain(".motion-control select {\n  width: 70px;");
    expect(css).toContain("grid-template-columns: repeat(6, minmax(0, 1fr));");
    expect(css).toContain(".dock-tool span,\n  .dock-tool.tool [data-i18n] {\n    display: block;");
    expect(css).toContain(".popover-kind {\n  white-space: nowrap;\n  flex: none;");
    for (const helper of ["normalizeWheelDelta", "panCanvasByWheel", "setStableLabel", "stabilizeCompoundButton", "setLocalizedText", "initStableI18nWidths"]) {
      expect(app).toContain(`function ${helper}(`);
    }
    // Wheel-vs-scroll decisions now run inside the preview origin (the Studio cannot read that DOM).
    for (const helper of ["normalizeWheelDelta", "canScrollInDirection", "shouldLetPrototypeScroll", "extractMotionInfo", "liveSelector"]) {
      expect(bridge).toContain(`function ${helper}(`);
    }
    expect(app).toContain('initStableI18nWidths();');
    expect(bridge).toContain('document.addEventListener("wheel", function (event)');
    expect(css).toContain("@media (max-height: 500px)");
    expect(css).toContain("@media (max-width: 720px) and (max-height: 500px)");
    if (process.platform !== "win32") {
      expect((statSync(SCRIPT).mode & 0o111) !== 0).toBe(true);
    }
  });

  test("parse cleanly as browser/adapter JavaScript with Bun.Transpiler", () => {
    const transpiler = new Bun.Transpiler({ loader: "js" });
    for (const rel of ["../public/app.js", "../public/format.js", "../public/preview-bridge.js", "../adapters/playwright-elements.mjs"]) {
      const code = readFileSync(join(import.meta.dir, rel), "utf8");
      expect(() => transpiler.transformSync(code)).not.toThrow();
    }
    expect(() => transpiler.transformSync("function broken( {")).toThrow();
  });

  test("contain no emoji", () => {
    const emoji = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u{1F3FB}-\u{1F3FF}\uFE0F]/u;
    const trackedFiles = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
      .split("\0")
      .filter(Boolean)
      .filter((file) => /\.(?:md|html|css|js|ts|mjs|json|ya?ml|toml|txt|sh|svg|xml|lock)$/i.test(file) || /(?:^|\/)(?:LICENSE|Makefile|\.gitignore|\.npmignore|\.editorconfig)$/.test(file));
    for (const file of trackedFiles) {
      const text = readFileSync(resolve(import.meta.dir, "..", file), "utf8");
      expect(emoji.test(text)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------- v0.2.0: dual runtime & 2-origin split

/** Minimal raw WebSocket client over node:net so the test controls every handshake header. */
async function wsHandshake(
  port: number,
  path: string,
  headers: Record<string, string>,
  send?: string,
): Promise<{ head: string; frames: string[] }> {
  const { connect } = await import("node:net");
  return await new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let buffer = Buffer.alloc(0);
    let head = "";
    const frames: string[] = [];
    let sent = false;
    const finish = () => {
      socket.destroy();
      resolve({ head, frames });
    };
    const timer = setTimeout(finish, 3000);
    socket.on("connect", () => {
      const hostLine = "Host" in headers ? [] : [`Host: 127.0.0.1:${port}`];
      const lines = [`GET ${path} HTTP/1.1`, ...hostLine, "Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version: 13"];
      for (const [key, value] of Object.entries(headers)) lines.push(`${key}: ${value}`);
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    });
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!head) {
        const end = buffer.indexOf("\r\n\r\n");
        if (end < 0) return;
        head = buffer.subarray(0, end).toString("latin1");
        buffer = buffer.subarray(end + 4);
        if (!head.startsWith("HTTP/1.1 101")) {
          clearTimeout(timer);
          return finish();
        }
      }
      while (buffer.length >= 2) {
        const length = buffer[1] & 0x7f;
        if (length >= 126 || buffer.length < 2 + length) break;
        frames.push(buffer.subarray(2, 2 + length).toString("utf8"));
        buffer = buffer.subarray(2 + length);
      }
      if (send && !sent && frames.length >= 1) {
        sent = true;
        const payload = Buffer.from(send);
        const mask = Buffer.from([1, 2, 3, 4]);
        const masked = Buffer.from(payload.map((byte, index) => byte ^ mask[index % 4]));
        socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, masked]));
      }
      if ((!send && frames.length >= 1) || (send && frames.length >= 2)) {
        clearTimeout(timer);
        finish();
      }
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      if (head) finish();
      else reject(error);
    });
    socket.on("close", () => {
      clearTimeout(timer);
      resolve({ head, frames });
    });
  });
}

describe("runtime", () => {
  test("Node version guard accepts >= 22.18.0 only", () => {
    expect(isSupportedNode("22.18.0")).toBe(true);
    expect(isSupportedNode("v24.1.0")).toBe(true);
    expect(isSupportedNode("26.0.0")).toBe(true);
    expect(isSupportedNode("22.17.9")).toBe(false);
    expect(isSupportedNode("20.19.0")).toBe(false);
  });

  test("CLI runs on Bun without warnings and the source has no Bun-only APIs", async () => {
    const proc = Bun.spawn([process.execPath, SCRIPT, "--version"], { stdout: "pipe", stderr: "pipe" });
    expect(await proc.exited).toBe(0);
    expect((await new Response(proc.stdout).text()).trim()).toBe("ui-fixer 0.2.2");
    expect((await new Response(proc.stderr).text()).trim()).toBe("");
    const source = readFileSync(SCRIPT, "utf8");
    for (const banned of ["Bun.", "import.meta.dir)", "import.meta.dir,", "require(\"../public/format.js\") as"]) {
      expect(source.includes(banned), banned).toBe(false);
    }
    expect(source).toContain("createRequire(import.meta.url)");
    expect(source).toContain("process.argv.slice(2)");
    expect(source).toContain('from "node:http"');
  });
});

describe("2-origin security boundary", () => {
  test("Studio and Preview listen on distinct loopback ports", () => {
    expect(server.studioOrigin).toBe(`http://127.0.0.1:${server.port}`);
    expect(server.previewOrigin).toBe(`http://127.0.0.1:${server.previewPort}`);
    expect(server.previewPort).toBeGreaterThan(0);
    expect(server.previewPort).not.toBe(server.port);
  });

  test("Studio GET / pins previewOrigin in CONFIG and CSP", async () => {
    const res = await fetch(server.url);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain(`frame-src 'self' blob: ${server.previewOrigin}`);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    const html = await res.text();
    expect(html).toContain(`"previewOrigin":"${server.previewOrigin}"`);
    const viaLocalhost = await (await fetch(server.url, { headers: { host: `localhost:${server.port}` } })).text();
    expect(viaLocalhost).toContain(`"previewOrigin":"http://localhost:${server.previewPort}"`);
  });

  test("Studio does not expose preview routes and Preview never exposes Studio routes or the token", async () => {
    for (const path of ["/__ui-fixer-bridge__.js", "/__ui-fixer__/local/x.html", "/local/x.html", "/some/app/route"]) {
      expect((await fetch(new URL(path, server.url))).status, path).toBe(404);
    }
    for (const path of ["/", "/index.html", "/app.js", "/format.js", "/style.css", "/api/screens", "/api/image/dir/01_main.png"]) {
      const res = await fetch(server.previewOrigin + path);
      expect(res.status, path).toBe(404);
      expect(await res.text()).not.toContain(server.token);
    }
    for (const path of ["/api/export", "/api/upload"]) {
      const res = await fetch(server.previewOrigin + path, {
        method: "POST",
        headers: { "content-type": "application/json", "x-ui-fixer-token": server.token },
        body: JSON.stringify({ annotations: [] }),
      });
      expect(res.status, path).toBe(404);
      expect(await res.text()).not.toContain(server.token);
    }
    const bridge = await fetch(server.previewOrigin + "/__ui-fixer-bridge__.js");
    expect(bridge.status).toBe(200);
    expect(bridge.headers.get("content-type")).toContain("text/javascript");
    expect(await bridge.text()).not.toContain(server.token);
    // Preview enforces its own Host allowlist (the Studio port is not a valid Host there).
    expect((await fetch(server.previewOrigin + "/__ui-fixer-bridge__.js", { headers: { host: `127.0.0.1:${server.port}` } })).status).toBe(403);
    expect((await fetch(server.previewOrigin + "/__ui-fixer-bridge__.js", { headers: { host: `localhost:${server.previewPort}` } })).status).toBe(200);
  });

  test("Studio POST rejects the preview Origin and Sec-Fetch-Site cross-site / same-site", async () => {
    const body = { name: "x.png", dataUrl: pngDataUrl(4, 4) };
    expect((await post("/api/upload", body, server.token, { origin: server.previewOrigin })).status).toBe(403);
    expect((await post("/api/export", { annotations: [] }, server.token, { origin: server.previewOrigin })).status).toBe(403);
    for (const site of ["cross-site", "same-site", "none"]) {
      expect((await post("/api/upload", body, server.token, { "sec-fetch-site": site, origin: server.studioOrigin })).status, site).toBe(403);
    }
    const ok = await post("/api/upload", body, server.token, { "sec-fetch-site": "same-origin", origin: server.studioOrigin });
    expect(ok.status).toBe(200);
    const viaLocalhost = await post("/api/upload", body, server.token, { "sec-fetch-site": "same-origin", origin: `http://localhost:${server.port}` });
    expect(viaLocalhost.status).toBe(200);
  });

  test("Studio refuses cross-origin subresource reads but allows top-level navigation", async () => {
    const read = await fetch(new URL("/api/screens", server.url), { headers: { "sec-fetch-site": "same-site", "sec-fetch-mode": "cors" } });
    expect(read.status).toBe(403);
    const page = await fetch(server.url, { headers: { "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors" } });
    expect(page.status).toBe(403);
    // Even refusals carry CORP same-origin, so a no-cors load from the preview port gets no opaque body.
    for (const response of [read, page]) {
      expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
    }
    const navigate = await fetch(server.url, { headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" } });
    expect(navigate.status).toBe(200);
  });

  test("request bodies over 256 MiB are refused with HTTP 413", async () => {
    const raw = await new Promise<string>((resolve, reject) => {
      let data = "";
      Bun.connect({
        hostname: "127.0.0.1",
        port: server.port,
        socket: {
          open(socket) {
            socket.write(`POST /api/export HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nContent-Type: application/json\r\nContent-Length: ${300 * 1024 * 1024}\r\nX-UI-Fixer-Token: ${server.token}\r\n\r\n{}`);
          },
          data(_socket, chunk) {
            data += chunk.toString();
            if (data.includes("\r\n\r\n")) _socket.end();
          },
          close() {
            resolve(data);
          },
          error(_socket, error) {
            reject(error);
          },
        },
      });
    });
    expect(raw.startsWith("HTTP/1.1 413")).toBe(true);
  });

  test("postMessage handlers check both origin and source", () => {
    const app = readFileSync(join(import.meta.dir, "../public/app.js"), "utf8").replace(/\r\n/g, "\n");
    const bridge = readFileSync(join(import.meta.dir, "../public/preview-bridge.js"), "utf8").replace(/\r\n/g, "\n");
    expect(app).not.toContain("contentDocument");
    expect(app).not.toContain("contentWindow.location");
    expect(app).toContain("if (!frame || event.source !== frame) return;");
    expect(app).toContain('if (event.origin !== "null") return;');
    expect(app).toContain("event.origin !== PREVIEW_ORIGIN");
    expect(app).toContain('var SANDBOX_STATIC = "allow-scripts";');
    expect(app).toContain('var SANDBOX_LIVE = "allow-scripts allow-same-origin allow-forms allow-popups";');
    expect(bridge).toContain("if (event.source !== window.parent) return;");
    expect(bridge).toContain("if (allowedOrigins.indexOf(event.origin) < 0) return;");
    expect(bridge).toContain("window.parent.postMessage(message, studioOrigin);");
    // "*" is used only for the opaque --build-static srcdoc; live previews always pin studioOrigin.
    expect(bridge.match(/postMessage\(message, "\*"\)/g)).toHaveLength(1);
    expect(bridge).toContain('if (STATIC) {\n    // The sandboxed srcdoc has an opaque origin and cannot name the parent origin reliably.\n    window.parent.postMessage(message, "*");');
    const html = readFileSync(join(import.meta.dir, "../public/index.html"), "utf8").replace(/\r\n/g, "\n");
    expect(html).toContain('<iframe id="liveFrame" class="live-frame" sandbox="allow-scripts" hidden></iframe>');
  });

  test("CSP and HTML helpers", () => {
    const origins = ["http://127.0.0.1:1", "http://localhost:1"];
    expect(adjustPreviewCsp(null, origins)).toEqual({ csp: "frame-ancestors http://127.0.0.1:1 http://localhost:1", nonce: null });
    expect(adjustPreviewCsp("script-src 'none'; frame-ancestors 'none'", origins).csp).toBe("script-src 'self'; frame-ancestors http://127.0.0.1:1 http://localhost:1");
    expect(adjustPreviewCsp("default-src https://cdn.example", origins).csp).toBe("default-src https://cdn.example 'self'; frame-ancestors http://127.0.0.1:1 http://localhost:1");
    expect(adjustPreviewCsp("script-src 'nonce-xyz'", origins).nonce).toBe("xyz");
    const dynamic = adjustPreviewCsp("script-src 'strict-dynamic' https:", origins);
    expect(dynamic.nonce).toBeTruthy();
    expect(dynamic.csp).toContain(`'nonce-${dynamic.nonce}'`);
    expect(injectIntoHtml("<!DOCTYPE html><html lang=en><head data-x='1'><title>a</title>", "<X>")).toBe("<!DOCTYPE html><html lang=en><head data-x='1'><X><title>a</title>");
    expect(injectIntoHtml("<!doctype html><p>a", "<X>")).toBe("<!doctype html><X><p>a");
    expect(injectIntoHtml("<p>$& $' $`</p>", "<X>")).toBe("<X><p>$& $' $`</p>");
  });
});

describe("WebSocket HMR relay", () => {
  test("parses and rewrites upgrade heads", () => {
    const head = parseRequestHead("GET /hmr?t=1 HTTP/1.1\r\nHost: 127.0.0.1:9\r\nOrigin: http://127.0.0.1:9\r\nX-UI-Fixer-Token: t\r\nSec-WebSocket-Protocol: vite-hmr");
    expect(head?.target).toBe("/hmr?t=1");
    const rewritten = rewriteUpgradeHead(head!, new URL("http://localhost:5173"), ["http://127.0.0.1:9", "http://localhost:9"]);
    expect(rewritten).toBe("GET /hmr?t=1 HTTP/1.1\r\nHost: localhost:5173\r\nOrigin: http://localhost:5173\r\nSec-WebSocket-Protocol: vite-hmr\r\n\r\n");
    // Only a preview origin is rewritten; a foreign Origin is never laundered into the upstream origin.
    const foreign = parseRequestHead("GET /hmr HTTP/1.1\r\nHost: 127.0.0.1:9\r\nOrigin: https://evil.example");
    expect(rewriteUpgradeHead(foreign!, new URL("http://localhost:5173"), ["http://127.0.0.1:9", "http://localhost:9"])).toContain("\r\nOrigin: https://evil.example\r\n");
    expect(rewriteUpgradeHead(head!, new URL("http://localhost:5173"))).toContain("\r\nOrigin: http://127.0.0.1:9\r\n");
    expect(parseRequestHead("garbage")).toBeNull();
    expect(parseRequestHead("GET / HTTP/1.1\r\nbad header")).toBeNull();
    // Bare LF, bare CR, NUL and obs-fold are malformed heads.
    expect(parseRequestHead("GET / HTTP/1.1\r\nHost: a\nX-Evil: 1")).toBeNull();
    expect(parseRequestHead("GET / HTTP/1.1\r\nHost: a\rX-Evil: 1")).toBeNull();
    expect(parseRequestHead("GET / HTTP/1.1\r\nHost: a\0b")).toBeNull();
    expect(parseRequestHead("GET / HTTP/1.1\r\nX-A: 1\r\n Host: evil")).toBeNull();
    expect(parseRequestHead("GET / HTTP/1.1\r\nHost : a")).toBeNull();
    expect(parseRequestHead("GET / HTTP/1.1\r\nX-Tab: a\tb")?.headers).toEqual([["X-Tab", "a\tb"]]);
  });

  test("refuses foreign or duplicate Origins and malformed heads without dialing the upstream", async () => {
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request, bunServer) {
        const data = { path: new URL(request.url).pathname + new URL(request.url).search, origin: request.headers.get("origin"), protocol: request.headers.get("sec-websocket-protocol") };
        const protocol = request.headers.get("sec-websocket-protocol");
        const upgraded = protocol
          ? bunServer.upgrade(request, { data, headers: { "Sec-WebSocket-Protocol": protocol.split(",")[0].trim() } })
          : bunServer.upgrade(request, { data });
        return upgraded ? undefined : new Response("plain");
      },
      websocket: {
        open(ws) {
          ws.send(JSON.stringify(ws.data));
        },
        message() {},
      },
    });
    // A counting TCP pass-through in front of the upstream: every dial the relay makes is visible.
    const { createServer: createTcpServer, connect: tcpConnect } = await import("node:net");
    let dials = 0;
    const tcpSockets = new Set<import("node:net").Socket>();
    const counter = createTcpServer((socket) => {
      dials++;
      const inner = tcpConnect(upstream.port, "127.0.0.1");
      for (const s of [socket, inner]) {
        tcpSockets.add(s);
        s.on("close", () => tcpSockets.delete(s));
        s.on("error", () => s.destroy());
      }
      socket.pipe(inner).pipe(socket);
    });
    await new Promise<void>((resolve) => counter.listen(0, "127.0.0.1", resolve));
    const counterPort = (counter.address() as import("node:net").AddressInfo).port;
    const relay = await startServer({
      ...parseArgs(["--url", `http://localhost:${counterPort}/`, "--out", join(root, "ws-origin-session"), "--no-open"]),
      port: 0,
    });
    const p = relay.previewPort;
    try {
      const refused: Array<[string, Record<string, string>, string]> = [
        ["foreign origin", { Origin: "https://evil.example" }, "403"],
        ["foreign loopback port (Studio)", { Origin: `http://127.0.0.1:${relay.port}` }, "403"],
        ["foreign loopback port (other)", { Origin: `http://localhost:${counterPort}` }, "403"],
        ["opaque origin", { Origin: "null" }, "403"],
        ["duplicate origin", { Origin: relay.previewOrigin, "X-Pad": `1\r\nOrigin: https://evil.example` }, "400"],
        ["duplicate identical origin", { Origin: relay.previewOrigin, "X-Pad": `1\r\nOrigin: ${relay.previewOrigin}` }, "400"],
        ["bare LF", { Origin: relay.previewOrigin, "X-Pad": "a\nOrigin: https://evil.example" }, "400"],
        ["bare CR", { Origin: relay.previewOrigin, "X-Pad": "a\rOrigin: https://evil.example" }, "400"],
        ["NUL", { Origin: relay.previewOrigin, "X-Pad": "a\0b" }, "400"],
        ["obs-fold", { Origin: relay.previewOrigin, "X-Pad": `1\r\n Host: 127.0.0.1:${p}` }, "400"],
      ];
      for (const [label, headers, status] of refused) {
        const result = await wsHandshake(p, "/_next/webpack-hmr?x=1", headers);
        expect(`${label}: ${result.head.split("\r\n")[0]}`).toBe(`${label}: HTTP/1.1 ${status} ${status === "403" ? "Forbidden" : "Bad Request"}`);
        expect(result.frames).toEqual([]);
      }
      expect(dials).toBe(0);

      // Both preview origins still upgrade, keep query and protocol, and are rewritten to the upstream origin.
      for (const origin of [`http://127.0.0.1:${p}`, `http://localhost:${p}`]) {
        const ok = await wsHandshake(p, "/?token=abc&x=1", { Origin: origin, "Sec-WebSocket-Protocol": "vite-hmr" });
        expect(ok.head.startsWith("HTTP/1.1 101")).toBe(true);
        expect(ok.head.toLowerCase()).toContain("sec-websocket-protocol: vite-hmr");
        expect(JSON.parse(ok.frames[0])).toEqual({ path: "/?token=abc&x=1", origin: `http://localhost:${counterPort}`, protocol: "vite-hmr" });
      }
      expect(dials).toBe(2);
    } finally {
      await relay.stop();
      for (const s of tcpSockets) s.destroy();
      counter.close();
      upstream.stop(true);
    }
  });

  test("relays Vite / Next.js HMR upgrades to the loopback upstream only", async () => {
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request, bunServer) {
        const url = new URL(request.url);
        const data = {
          path: url.pathname + url.search,
          host: request.headers.get("host"),
          origin: request.headers.get("origin"),
          protocol: request.headers.get("sec-websocket-protocol"),
          token: request.headers.get("x-ui-fixer-token"),
        };
        const protocol = request.headers.get("sec-websocket-protocol");
        const upgraded = protocol
          ? bunServer.upgrade(request, { data, headers: { "Sec-WebSocket-Protocol": protocol.split(",")[0].trim() } })
          : bunServer.upgrade(request, { data });
        if (upgraded) return undefined;
        return new Response("plain");
      },
      websocket: {
        open(ws) {
          ws.send(JSON.stringify(ws.data));
        },
        message(ws, message) {
          ws.send(`echo:${message}`);
        },
      },
    });
    const relay = await startServer({
      ...parseArgs(["--url", `http://localhost:${upstream.port}/app`, "--out", join(root, "ws-session"), "--no-open"]),
      port: 0,
    });
    try {
      const vite = await wsHandshake(
        relay.previewPort,
        "/?token=abc&x=1",
        { Origin: relay.previewOrigin, "Sec-WebSocket-Protocol": "vite-hmr", "X-UI-Fixer-Token": relay.token },
        "ping",
      );
      expect(vite.head.startsWith("HTTP/1.1 101")).toBe(true);
      expect(vite.head.toLowerCase()).toContain("sec-websocket-protocol: vite-hmr");
      const seen = JSON.parse(vite.frames[0]);
      expect(seen).toEqual({
        path: "/?token=abc&x=1",
        host: `localhost:${upstream.port}`,
        origin: `http://localhost:${upstream.port}`,
        protocol: "vite-hmr",
        token: null,
      });
      expect(vite.frames[1]).toBe("echo:ping");

      const next = await wsHandshake(relay.previewPort, "/_next/webpack-hmr?id=1", { Origin: relay.previewOrigin });
      expect(JSON.parse(next.frames[0]).path).toBe("/_next/webpack-hmr?id=1");

      // A real WebSocket client end to end.
      const socket = new WebSocket(`ws://127.0.0.1:${relay.previewPort}/_next/hmr`, ["vite-hmr"]);
      const messages: string[] = [];
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("no websocket echo")), 3000);
        socket.onmessage = (event) => {
          messages.push(String(event.data));
          if (messages.length === 1) socket.send("hello");
          else {
            clearTimeout(timer);
            resolve();
          }
        };
        socket.onerror = () => reject(new Error("websocket error"));
      });
      expect(socket.protocol).toBe("vite-hmr");
      expect(JSON.parse(messages[0]).path).toBe("/_next/hmr");
      expect(messages[1]).toBe("echo:hello");
      socket.close();

      const badHost = await wsHandshake(relay.previewPort, "/", { Host: "evil.example" });
      expect(badHost.head.startsWith("HTTP/1.1 403")).toBe(true);
      const doubleHost = await wsHandshake(relay.previewPort, "/", { "X-Pad": `1\r\nHost: 127.0.0.1:${relay.previewPort}` });
      expect(doubleHost.head.startsWith("HTTP/1.1 400")).toBe(true);
      const protocolRelative = await wsHandshake(relay.previewPort, "//evil.example/hmr", {});
      expect(protocolRelative.head.startsWith("HTTP/1.1 400")).toBe(true);
      // The Studio port never relays upgrades.
      const studio = await wsHandshake(relay.port, "/", {});
      expect(studio.head.startsWith("HTTP/1.1 101")).toBe(false);
      // Without --url there is nothing to relay to.
      const none = await wsHandshake(server.previewPort, "/", {});
      expect(none.head.startsWith("HTTP/1.1 404")).toBe(true);
    } finally {
      await relay.stop();
      upstream.stop(true);
    }
  });

  test("non-loopback upstreams are rejected before any server starts", async () => {
    for (const target of ["http://10.0.0.1:5173", "http://example.com", "ws://localhost:5173"]) {
      expect(() => parseArgs(["--url", target])).toThrow(UsageError);
      await expect(startServer({ url: target, out: join(root, "never") })).rejects.toThrow(UsageError);
    }
  });
});

describe("export rounds, immutable numbering and motion persistence", () => {
  test("archives sequential rounds while keeping root feedback files", async () => {
    const roundsRoot = join(root, "rounds-case");
    const roundsOut = join(roundsRoot, "out");
    mkdirSync(roundsRoot, { recursive: true });
    const exporter = await startServer({ dir, out: roundsOut, title: "Rounds", port: 0, open: false, lang: "en", langExplicit: false });
    const send = (body: unknown) =>
      fetch(new URL("/api/export", exporter.url), {
        method: "POST",
        headers: { "content-type": "application/json", "x-ui-fixer-token": exporter.token, origin: exporter.studioOrigin, "sec-fetch-site": "same-origin" },
        body: JSON.stringify(body),
      });
    try {
      const annotations = [
        {
          id: "a2",
          n: 2,
          screenId: "dir:01_main.png",
          kind: "element",
          rect: [10, 20, 30, 12],
          element: { role: "button", label: "Send", selector: "button.send" },
          motion: "transform 380ms cubic-bezier(0.34, 1.56, 0.64, 1) running 42% · speed=0.25x · frozen",
          route: "/settings",
          viewport: "820x1180",
          comment: "first",
        },
        { id: "a5", n: 5, screenId: "dir:02_plain.png", kind: "pin", rect: [3, 4, 0, 0], comment: "second" },
      ];
      const first = await send({ annotations, nextN: 7, crops: { a2: pngDataUrl(8, 8) }, images: { "dir:01_main.png": pngDataUrl(120, 80) } });
      expect(first.status).toBe(200);
      const firstData = await first.json();
      expect(firstData.round).toBe(1);
      expect(firstData.files.round.dir).toBe(join(roundsOut, "rounds", "round-001"));
      const second = await send({ annotations: annotations.slice(1), nextN: 7 });
      expect(second.status).toBe(200);
      expect((await second.json()).round).toBe(2);

      for (const file of ["feedback.json", "feedback.md", "crops/a2.png", "annotated/01_main_annotated.png"]) {
        expect(statSync(join(roundsOut, "rounds", "round-001", file)).size).toBeGreaterThan(0);
      }
      for (const file of ["feedback.json", "feedback.md"]) {
        expect(statSync(join(roundsOut, "rounds", "round-002", file)).size).toBeGreaterThan(0);
      }
      expect(existsSync(join(roundsOut, "rounds", "round-002", "crops"))).toBe(false);

      const archived = JSON.parse(readFileSync(join(roundsOut, "rounds", "round-001", "feedback.json"), "utf8"));
      expect(archived.round).toBe(1);
      expect(archived.nextN).toBe(7);
      expect(archived.annotations.map((a: { n: number }) => a.n)).toEqual([2, 5]);
      expect(archived.annotations[0].motion).toBe(annotations[0].motion);
      expect(archived.annotations[0].element.selector).toBe("button.send");
      expect(archived.paths.crops.a2).toBe(join(roundsOut, "rounds", "round-001", "crops", "a2.png"));
      const archivedMd = readFileSync(join(roundsOut, "rounds", "round-001", "feedback.md"), "utf8");
      expect(archivedMd).toContain("Round: 1");
      expect(archivedMd).toContain("### #2 Element");
      expect(archivedMd).toContain("### #5 Pin");
      expect(archivedMd).toContain("cubic-bezier(0.34, 1.56, 0.64, 1)");
      expect(archivedMd).toContain("- Selector: `button.send`");

      const latest = JSON.parse(readFileSync(join(roundsOut, "feedback.json"), "utf8"));
      expect(latest.round).toBe(2);
      expect(latest.annotations.map((a: { n: number }) => a.n)).toEqual([5]);
      expect(readFileSync(join(roundsOut, "feedback.md"), "utf8")).toContain("Round: 2");
      expect(nextRoundNumber(join(roundsOut, "rounds"))).toBe(3);

      const listed = await (await fetch(new URL("/api/screens", exporter.url))).json();
      expect(listed.round).toBe(2);
      expect(listed.session.nextN).toBe(7);
    } finally {
      await exporter.stop();
    }
  });

  test("refuses to archive rounds through a symlink that leaves --out", async () => {
    const caseRoot = join(root, "rounds-symlink");
    const caseOut = join(caseRoot, "out");
    const escape = join(caseRoot, "escape");
    mkdirSync(caseOut, { recursive: true });
    mkdirSync(escape, { recursive: true });
    try {
      symlinkSync(escape, join(caseOut, "rounds"), "dir");
    } catch {
      return; // symlinks unavailable (e.g. Windows without privileges)
    }
    const exporter = await startServer({ dir, out: caseOut, title: "Rounds", port: 0, open: false, lang: "en", langExplicit: false });
    try {
      const res = await fetch(new URL("/api/export", exporter.url), {
        method: "POST",
        headers: { "content-type": "application/json", "x-ui-fixer-token": exporter.token },
        body: JSON.stringify({ annotations: [{ id: "a1", n: 1, screenId: "dir:01_main.png", kind: "pin", rect: [1, 1, 0, 0] }] }),
      });
      expect(res.status).toBe(403);
      expect(existsSync(join(escape, "round-001"))).toBe(false);
      expect(existsSync(join(caseOut, "feedback.json"))).toBe(false);
    } finally {
      await exporter.stop();
    }
  });

  test("the Studio keeps numbers immutable and restores motion / selector / route / viewport", () => {
    const app = readFileSync(join(import.meta.dir, "../public/app.js"), "utf8");
    expect(app).not.toContain("function renumber(");
    expect(app).toContain("a.n = state.nextN++;");
    expect(app).toContain("nextN: state.nextN, annotations: state.annotations");
    // A reload inside the 250 ms draft debounce must not lose the last edit.
    expect(app).toContain('window.addEventListener("pagehide"');
    // Only the handshake may be posted before the bridge reports ready (no target-origin mismatches).
    expect(app).toContain('if (message.type !== "hello" && !state.bridgeReady) return false;');
    const load = app.slice(app.indexOf("function loadAnnotations("), app.indexOf("function boot("));
    for (const field of ["n: Number.isInteger(a.n)", "motion: typeof a.motion", "route: text(a.route", "viewport: text(a.viewport", "restored.selector = selector"]) {
      expect(load, field).toContain(field);
    }
  });

  test("Markdown carries the round when present and stays unchanged otherwise", () => {
    const screens = [{ id: "s", name: "s.png", width: 10, height: 10 }];
    const annotations = [{ id: "a1", n: 3, screenId: "s", kind: "pin", rect: [1, 1, 0, 0] }];
    expect(buildMarkdown({ screens, annotations, round: 4, createdAt: "x" })).toContain("Created: x\nRound: 4\n");
    expect(buildMarkdown({ lang: "ja", screens, annotations, round: 4, createdAt: "x" })).toContain("作成: x\nラウンド: 4\n");
    expect(buildMarkdown({ screens, annotations, createdAt: "x" })).not.toContain("Round:");
    expect(buildMarkdown({ screens, annotations, createdAt: "x" })).toContain("### #3 Pin");
  });
});

// ---------------------------------------------------------------- v0.2.1: Full-page live height & collapsible panels

/**
 * Evaluates self-contained helper functions copied verbatim out of a browser IIFE (public/*.js). A helper runs from
 * `function name(` to the closing brace at the same indentation (app.js indents its IIFE body, the bridge does not).
 */
function browserHelpers(rel: string, names: string[]): Record<string, (...args: any[]) => any> {
  const source = readFileSync(join(import.meta.dir, rel), "utf8").replace(/\r\n/g, "\n");
  const bodies = names.map((name) => {
    const found = new RegExp(`\\n( *)function ${name}\\(`).exec(source);
    expect(found).not.toBeNull();
    const indent = found![1], start = found!.index;
    const end = source.indexOf(`\n${indent}}\n`, start);
    expect(end).toBeGreaterThan(start);
    return source.slice(start, end + indent.length + 3);
  });
  return new Function(`${bodies.join("\n")}\nreturn { ${names.join(", ")} };`)();
}

describe("v0.2.1 Full-page live height", () => {
  const { pinViewportUnits, docSizeDecision } = browserHelpers("../public/preview-bridge.js", ["pinViewportUnits", "docSizeDecision"]);
  const { validDocSize, fitPlacement } = browserHelpers("../public/app.js", ["validDocSize", "fitPlacement"]);
  const LIMITS = { max: 16384, maxSteps: 3, echoWindow: 1500 };
  // The shipped ECHO_WINDOW_MS; LIMITS above keeps a wider window as a stricter stress setting.
  const LIVE = { ...LIMITS, echoWindow: 300 };
  const start = (height: number, inner = 900) => ({ height, raw: height, inner, baseInner: inner, k: 0, steps: 0, flow: height, grewAt: 0 });

  test("pins viewport units to the preset viewport and leaves other lengths alone", () => {
    expect(pinViewportUnits("100vh", 1440, 900)).toBe("900px");
    expect(pinViewportUnits("calc(100dvh - 64px)", 390, 844)).toBe("calc(844px - 64px)");
    expect(pinViewportUnits("50svh 25lvh", 1440, 900)).toBe("450px 225px");
    expect(pinViewportUnits("10vmin", 1440, 900)).toBe("90px");
    expect(pinViewportUnits("10vmax", 1440, 900)).toBe("144px");
    expect(pinViewportUnits("max(80vh,600px)", 1440, 900)).toBe("max(720px,600px)");
    expect(pinViewportUnits("33.3vh", 1440, 900)).toBe("299.7px");
    expect(pinViewportUnits("100vw", 1440, 900)).toBe("100vw");
    expect(pinViewportUnits("var(--h-100vh)", 1440, 900)).toBe("var(--h-100vh)");
    expect(pinViewportUnits("100vhx", 1440, 900)).toBe("100vhx");
    expect(pinViewportUnits("12px", 1440, 900)).toBe("12px");
  });

  test("an innerHeight-sized hero (100vh + 3,500px) converges at 4,400px instead of running away", () => {
    // The page height follows the frame: raw = 3500 + innerHeight. The Studio sets the frame to every report.
    let prev = start(4400);
    let frame = 900;
    const reports: number[] = [];
    for (let i = 0; i < 20; i++) {
      frame = prev.height;
      const decision = docSizeDecision(prev, { raw: 3500 + frame, inner: frame, flow: 3500 + frame, dirty: false, now: 100 * (i + 1) }, LIMITS);
      if (decision.report) reports.push(decision.state.height);
      expect(decision.rebase).toBe(false);
      prev = decision.state;
    }
    expect(prev.k).toBe(1);
    expect(prev.height).toBe(4400);
    expect(reports).toEqual([]);
  });

  test("two stretching 100vh blocks during DOM churn are learnt as k = 2; plain growth is still reported", () => {
    let prev = start(4400);
    const echo = docSizeDecision(prev, { raw: 3500 + 2 * 4400 - 900, inner: 4400, flow: 0, dirty: true, now: 50 }, LIMITS);
    expect(echo.state.k).toBe(2);
    expect(echo.report).toBe(false);
    prev = echo.state;
    const grown = docSizeDecision(prev, { raw: prev.raw + 600, inner: 4400, flow: 0, dirty: true, now: 4000 }, LIMITS);
    expect(grown.report).toBe(true);
    expect(grown.state.height).toBe(5000);
    expect(grown.state.steps).toBe(0);
  });

  test("an unexplained echo is cut off after 3 growth steps inside the echo window, and capped at 16,384px", () => {
    let prev = start(1000);
    const heights: number[] = [];
    let suppressed = 0;
    for (let i = 0; i < 8; i++) {
      // The page grows by 1.5x every frame expansion (not a whole multiple), with DOM churn.
      const inner = prev.height;
      const decision = docSizeDecision(prev, { raw: Math.round(prev.raw + (inner - prev.inner) * 1.5 + 300), inner, flow: 0, dirty: true, now: 100 * (i + 1) }, LIMITS);
      if (decision.report) heights.push(decision.state.height);
      else suppressed++;
      prev = decision.state;
    }
    expect(heights.length).toBeLessThanOrEqual(3);
    expect(suppressed).toBeGreaterThan(0);
    expect(Math.max(...heights)).toBeLessThan(16384);
    const capped = docSizeDecision(start(900), { raw: 20000, inner: 900, flow: 20000, dirty: true, now: 10 }, LIMITS);
    expect(capped.report).toBe(true);
    expect(capped.state.height).toBe(16384);
  });

  test("the growth budget is not refilled when the echo window elapses: a ticker cannot restart the climb", () => {
    // JS hero = 0.8 * innerHeight + 3,500px, with a 100ms setInterval ticker dirtying the DOM for 20s.
    // 0.8 is not a whole multiple, so k is never learnt; the Studio sets the frame to every report.
    let prev = start(4220);
    const reports: { at: number; height: number }[] = [];
    for (let now = 100; now <= 20000; now += 100) {
      const inner = prev.height;
      const decision = docSizeDecision(prev, { raw: Math.round(3500 + 0.8 * inner), inner, flow: 0, dirty: true, now }, LIMITS);
      if (decision.report) reports.push({ at: now, height: decision.state.height });
      expect(decision.rebase).toBe(false);
      prev = decision.state;
    }
    expect(reports.length).toBe(3);
    expect(reports.every((r) => r.at < LIMITS.echoWindow)).toBe(true);
    expect(prev.steps).toBe(3);
    expect(prev.height).toBe(reports[2].height);
    expect(prev.height).toBeLessThan(16384);
  });

  test("the bridge ships a 300ms echo window; a ticker stays bounded with it as well", () => {
    const bridge = readFileSync(join(import.meta.dir, "../public/preview-bridge.js"), "utf8");
    expect(bridge).toContain("var ECHO_WINDOW_MS = 300;");
    expect(bridge).toContain("grewAt: 0, echo: 0 };");
    // Same innerHeight * 0.8 + 100ms ticker page as above, with the shipped window.
    let prev = start(4220);
    const reportedAt: number[] = [];
    for (let now = 100; now <= 20000; now += 100) {
      const inner = prev.height;
      const decision = docSizeDecision(prev, { raw: Math.round(3500 + 0.8 * inner), inner, flow: 0, dirty: true, now }, LIVE);
      if (decision.report) reportedAt.push(now);
      expect(decision.rebase).toBe(false);
      prev = decision.state;
    }
    expect(reportedAt).toEqual([100, 200, 300]);
    expect(prev.steps).toBe(3);
    expect(prev.echo).toBeGreaterThan(0);
    expect(prev.height).toBeLessThan(16384);
  });

  test("a spent budget stays spent across an elapsed echo window until configureDoc starts a new cycle", () => {
    for (const limits of [LIMITS, LIVE]) {
      // 3 steps spent at 6,000px. The Studio grows the frame 5,200 -> 6,000 and the page echoes 0.8x (+640).
      const spent = { ...start(6000), inner: 5200, raw: 6000, flow: 6000, steps: 3, grewAt: 100 };
      const echo = docSizeDecision(spent, { raw: 6640, inner: 6000, flow: 6640, dirty: true, now: 400 }, limits);
      expect(echo).toMatchObject({ report: false, rebase: false });
      expect(echo.state).toMatchObject({ steps: 3, height: 6000, echo: 640, grewAt: 400, k: 0 });
      // 1. A ticker re-measuring the unchanged page after the echo window stays silent.
      let prev = echo.state;
      for (let now = 500; now <= 20000; now += 100) {
        const tick = docSizeDecision(prev, { raw: 6640, inner: 6000, flow: 6640, dirty: true, now }, limits);
        expect(tick).toMatchObject({ report: false, rebase: false });
        prev = tick.state;
      }
      expect(prev).toMatchObject({ steps: 3, height: 6000, echo: 640 });
      // 2. Genuine late page growth (+600, frame unchanged, outside the window) is reported; the
      //    budget is not refilled, so the frame echo that follows is absorbed at once.
      const late = docSizeDecision(prev, { raw: 7240, inner: 6000, flow: 7240, dirty: true, now: 25000 }, limits);
      expect(late).toMatchObject({ report: true, rebase: false });
      expect(late.state).toMatchObject({ height: 6600, steps: 3, echo: 640 });
      const followed = docSizeDecision(late.state, { raw: 7720, inner: 6600, flow: 7720, dirty: true, now: 25150 }, limits);
      expect(followed).toMatchObject({ report: false, rebase: false });
      expect(followed.state).toMatchObject({ height: 6600, steps: 3, echo: 1120, grewAt: 25150 });
      const quiet = docSizeDecision(followed.state, { raw: 7720, inner: 6600, flow: 7720, dirty: true, now: 30000 }, limits);
      expect(quiet.report).toBe(false);
      // configureDoc() measures afresh (doc.last = null -> steps: 0, echo: 0), so growth is reported again.
      const fresh = docSizeDecision({ ...spent, steps: 0 }, { raw: 6640, inner: 6000, flow: 6640, dirty: true, now: 400 }, limits);
      expect(fresh.report).toBe(true);
      expect(fresh.state).toMatchObject({ height: 6640, steps: 1, echo: 0 });
      // A partly spent budget: late page growth is reported without spending it.
      const partial = docSizeDecision({ ...spent, inner: 6000, steps: 2 }, { raw: 6800, inner: 6000, flow: 6800, dirty: true, now: 100 + 10 * limits.echoWindow }, limits);
      expect(partial.report).toBe(true);
      expect(partial.state.steps).toBe(2);
    }
  });

  test("ordinary growth in 600px steps 350ms apart (gallery, streamed list) is followed to the full height, every step reported (B4)", () => {
    for (const limits of [LIMITS, LIVE]) {
      // A 1,200px page at the 900px preset; then ten 600px blocks / images arrive 350ms apart. After
      // each report the Studio grows the frame to it, which the bridge reads ~200ms later. The page
      // never reads a viewport height, so no growth is taken for a frame echo.
      let prev: any = { ...start(1200), inner: 900 };
      let content = 1200;
      const reports: number[] = [];
      const resizeTo = (now: number) => {
        const frame = prev.height;
        const resized = docSizeDecision(prev, { raw: Math.max(content, frame), inner: frame, flow: content, dirty: true, vpRead: false, now }, limits);
        expect(resized).toMatchObject({ report: false, rebase: false });
        expect(resized.state.k).toBe(0);
        prev = resized.state;
      };
      resizeTo(150);
      for (let i = 1; i <= 10; i++) {
        const t = 350 * i;
        content += 600;
        const grown = docSizeDecision(prev, { raw: content, inner: prev.inner, flow: content, dirty: true, vpRead: false, now: t }, limits);
        expect(grown.report).toBe(true);
        expect(grown.state).toMatchObject({ height: content, steps: 0, echo: 0, k: 0 });
        reports.push(grown.state.height);
        prev = grown.state;
        resizeTo(t + 200);
      }
      expect(reports).toEqual([1800, 2400, 3000, 3600, 4200, 4800, 5400, 6000, 6600, 7200]);
      expect(prev).toMatchObject({ height: 7200, inner: 7200, echo: 0, k: 0, steps: 0 });
      // An Interact-mode accordion opens 1,500px long after load: reported in one step.
      content += 1500;
      const opened = docSizeDecision(prev, { raw: content, inner: prev.inner, flow: content, dirty: true, vpRead: false, now: 9000 }, limits);
      expect(opened.report).toBe(true);
      expect(opened.state).toMatchObject({ height: 8700, echo: 0, k: 0 });
    }
  });

  test("exactly five 600px steps (600 header + 5 x 600 + 300 footer) settle at 3,900px; a later +1,500px reaches 5,400px (B4)", () => {
    for (const limits of [LIMITS, LIVE]) {
      let prev: any = start(900);
      let content = 900;
      let now = 0;
      const read = (inner: number, at: number) => {
        now = at;
        const decision = docSizeDecision(prev, { raw: Math.max(content, inner), inner, flow: content, dirty: true, vpRead: false, now }, limits);
        expect(decision.rebase).toBe(false);
        prev = decision.state;
        return decision;
      };
      for (let i = 1; i <= 5; i++) {
        content += 600;
        const grown = read(prev.inner, 350 * i);
        expect(grown.report).toBe(true);
        expect(grown.state).toMatchObject({ height: content, steps: 0, echo: 0, k: 0 });
        read(prev.height, 350 * i + 200);
      }
      // Idle re-reads for 5s: nothing is held back, nothing changes.
      for (let t = now + 100; t <= 7000; t += 100) expect(read(prev.inner, t).report).toBe(false);
      expect(prev).toMatchObject({ height: 3900, inner: 3900, steps: 0, echo: 0, k: 0, pend: false });
      content += 1500;
      const opened = read(prev.inner, 9000);
      expect(opened.report).toBe(true);
      expect(opened.state).toMatchObject({ height: 5400, echo: 0 });
      read(prev.height, 9200);
      expect(prev).toMatchObject({ height: 5400, inner: 5400, echo: 0 });
    }
  });

  /**
   * A page whose resize handler is debounced: hero = ratio * innerHeight + 3,500px, applied `delay` ms
   * after the bridge's post-resize reading (which still sees the old hero, dRaw === 0). The page reads
   * innerHeight when it applies the hero, so that reading carries vpRead. The Studio resizes the frame to
   * every report; the bridge also re-reads every 100ms. `hero0` is the hero at the first reading (0 when
   * a hidden --build-static srcdoc ran the page script at innerHeight 0).
   */
  const debouncedPage = (ratio: number, delay: number, limits: typeof LIMITS, hero0 = Math.round(ratio * 900)) => {
    let hero = hero0;
    let extra = 0;
    let now = 0;
    let prev: any = start(3500 + hero);
    const reports: { at: number; height: number }[] = [];
    const read = (inner: number, vpRead: boolean) => {
      const content = 3500 + hero + extra;
      const decision = docSizeDecision(prev, { raw: Math.max(content, inner), inner, flow: content, dirty: true, vpRead, now }, limits);
      expect(decision.rebase).toBe(false);
      if (decision.report) reports.push({ at: now, height: decision.state.height });
      prev = decision.state;
    };
    const run = (until: number) => {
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
    return { run, reports, state: () => prev, grow: (px: number) => (extra += px) };
  };

  test("a debounced innerHeight * 0.8 echo (250ms / 500ms after the resize) stops after 3 steps; later page growth is still reported", () => {
    for (const limits of [LIMITS, LIVE]) {
      for (const delay of [250, 500]) {
        const page = debouncedPage(0.8, delay, limits);
        page.run(20000);
        expect(page.reports.map((r) => r.height)).toEqual([6876, 9001, 10701]);
        expect(page.reports.every((r) => r.at < 3000)).toBe(true);
        expect(page.state()).toMatchObject({ height: 10701, steps: 3, echo: 1360, k: 0, pend: false });
        // Genuine +1,500px growth 10s after settling (no viewport read): reported once; its deferred
        // +1,200px echo (read with vpRead) is absorbed for good.
        page.grow(1500);
        page.run(30000);
        expect(page.reports.map((r) => r.height)).toEqual([6876, 9001, 10701, 12201]);
        expect(page.state()).toMatchObject({ height: 12201, steps: 3, echo: 2560, k: 0, pend: false, absAt: 0 });
      }
    }
  });

  test("a debounced innerHeight * 1.0 echo (400ms) stops after 3 steps at 14,900px", () => {
    for (const limits of [LIMITS, LIVE]) {
      const page = debouncedPage(1, 400, limits);
      page.run(20000);
      expect(page.reports.map((r) => r.height)).toEqual([7900, 11400, 14900]);
      expect(page.state()).toMatchObject({ height: 14900, steps: 3, echo: 3500, k: 0 });
    }
  });

  test("a hidden --build-static srcdoc (hero 0 at innerHeight 0, first reading 3,500px) keeps the 3-step bound (B5)", () => {
    for (const limits of [LIMITS, LIVE]) {
      for (const delay of [250, 400, 500]) {
        const slow = debouncedPage(0.8, delay, limits, 0);
        slow.run(20000);
        expect(slow.reports.map((r) => r.height)).toEqual([6300, 8540, 10332]);
        expect(slow.state()).toMatchObject({ height: 10332, steps: 3, k: 0 });
        slow.grow(1500);
        slow.run(30000);
        expect(slow.reports.map((r) => r.height)).toEqual([6300, 8540, 10332, 11832]);
      }
      const whole = debouncedPage(1, 400, limits, 0);
      whole.run(20000);
      expect(whole.reports.map((r) => r.height)).toEqual([7000, 10500, 14000]);
      expect(whole.state()).toMatchObject({ height: 14000, steps: 3, k: 0 });
      expect(Math.max(...whole.reports.map((r) => r.height))).toBeLessThan(16384);
    }
  });

  test("continuous growth equal to the frame expansion is not learnt as k = 1 (N8); an over-estimated k heals", () => {
    const prev = { height: 3000, raw: 3000, inner: 2400, baseInner: 900, k: 0, steps: 0, flow: 3000, grewAt: 0 };
    const grown = docSizeDecision(prev, { raw: 3600, inner: 3000, flow: 3600, dirty: true, now: 1200 }, LIVE);
    expect(grown.report).toBe(true);
    expect(grown.state).toMatchObject({ k: 0, height: 3600 });
    const over = { ...prev, k: 2, raw: 4500 };
    expect(docSizeDecision(over, { raw: 5100, inner: 3000, flow: 0, dirty: true, now: 1200 }, LIVE).state.k).toBe(1);
    expect(docSizeDecision(over, { raw: 4500, inner: 3000, flow: 0, dirty: true, now: 1200 }, LIVE).state.k).toBe(0);
    // Without DOM churn (a CSS transition) a later expansion does not learn k either.
    expect(docSizeDecision(prev, { raw: 3604, inner: 3000, flow: 3604, dirty: false, now: 1200 }, LIVE).state).toMatchObject({ k: 0, height: 3604 });
  });

  // Readings recorded in headless Chrome (Interact-mode accordion, transition: height 1s ease, click at ~700ms):
  // offsets from the closed height. The Studio follows every report, so each reading's frame is the last report.
  const TRANSITION = [229, 613, 987, 1228, 1374, 1457, 1494, 1500, 1500, 1500];
  const TRANSITION_AT = [820, 946, 1074, 1209, 1342, 1477, 1608, 1740, 1865, 2000];

  test("a 1s height transition (+1,500px) is followed to the full height: growth absorbed after a spent budget is given back", () => {
    let prev: any = { ...start(3300), inner: 3300, baseInner: 900 };
    TRANSITION.forEach((offset, i) => {
      const decision = docSizeDecision(prev, { raw: 3300 + offset, inner: prev.height, flow: 3300 + offset, dirty: TRANSITION_AT[i] < 1700, vpRead: false, now: TRANSITION_AT[i] }, LIVE);
      expect(decision.rebase).toBe(false);
      prev = decision.state;
    });
    expect(prev).toMatchObject({ height: 4800, k: 0, echo: 0, steps: 3, pend: false });
    // The transition ends inside the echo window: the bridge schedules one more reading (pend), which
    // gives the absorbed growth back although the page no longer grows.
    prev = { ...start(3300), inner: 3300, baseInner: 900 };
    const settle: [number, number][] = [[820, 3529], [946, 3913], [1074, 4287], [1209, 4528], [1342, 4674], [1477, 4800]];
    for (const [now, raw] of settle) prev = docSizeDecision(prev, { raw, inner: prev.height, flow: raw, dirty: true, vpRead: false, now }, LIVE).state;
    expect(prev).toMatchObject({ height: 4528, echo: 272, pend: true });
    const settled = docSizeDecision(prev, { raw: 4800, inner: 4528, flow: 4800, dirty: false, vpRead: false, now: 1477 + 440 }, LIVE);
    expect(settled).toMatchObject({ report: true, rebase: false });
    expect(settled.state).toMatchObject({ height: 4800, echo: 0, pend: false, absAt: 0 });
    // The same growth read right after the page read innerHeight is a confirmed frame echo: never given back.
    const confirmed = docSizeDecision({ ...prev, pend: false, absAt: 0 }, { raw: 4800, inner: 4528, flow: 4800, dirty: false, vpRead: true, now: 1477 + 440 }, LIVE);
    expect(confirmed).toMatchObject({ report: false, rebase: false });
    expect(confirmed.state).toMatchObject({ height: 4528, echo: 272, absAt: 0, pend: false });
    const bridge = readFileSync(join(import.meta.dir, "../public/preview-bridge.js"), "utf8");
    expect(bridge).toContain('if (doc.last.pend && !prevPend && !decision.report) setTimeout(function () { scheduleMeasure("settle"); }, ECHO_WINDOW_MS + 20);');
    expect(bridge).toContain("var vpRead = vpEchoAt > doc.vpSeen && now - vpEchoAt < 1500, vpSame = !vpRead && vpSameAt > doc.vpSeen && now - vpSameAt < 1500;");
    expect(bridge).toContain("if (vpRead) doc.vpSeen = vpEchoAt;\n  if (vpSame) vpSameAt = 0;");
    expect(bridge).toContain("vpRead: vpRead, vpSame: vpSame, now: now }");
    expect(bridge).toContain("innerGrewAt = vpAt = vpEchoAt = doc.vpSeen = vpSameAt = 0; vpMatchEl = vpEchoEl = vpTexts = vpSheetLen = null; vpNotHero = new WeakSet(); vpAnyTask = 0; vpNotAffine = new WeakSet(); vpAff = new WeakMap();");
    expect(bridge.match(/curInner = prevInner = (inner|readInnerHeight\(\)); resetEcho\(\);/g)).toHaveLength(2);
    expect(bridge).not.toContain("viewportReadAt");
    expect(bridge).not.toContain("DEFER_WINDOW_MS");
  });

  test("five recorded 1s transitions (+1,500px each) in one cycle are all followed without clipping (N8b); idle pages stop measuring (N11)", () => {
    for (const ending of ["full", "settle"]) {
      let prev: any = { ...start(3300), inner: 3300, baseInner: 900 };
      const settles: number[] = [];
      for (let j = 0; j < 5; j++) {
        const at = 3000 * j;
        // "settle": each transition's readings stop inside the echo window; the bridge's one-shot
        // settle reading (ECHO_WINDOW_MS + 20 after pend, plus the 120ms throttle) has to finish it.
        const count = ending === "full" ? TRANSITION.length : 6;
        for (let i = 0; i < count; i++) {
          const offset = ending === "full" ? TRANSITION[i] : Math.min(1500, TRANSITION[i] + (i === 5 ? 43 : 0));
          const before = prev.pend;
          const decision = docSizeDecision(prev, { raw: 3300 + 1500 * j + offset, inner: prev.height, flow: 0, dirty: true, vpRead: false, now: at + TRANSITION_AT[i] }, LIVE);
          prev = decision.state;
          if (prev.pend && !before && !decision.report) settles.push(at + TRANSITION_AT[i] + 320 + 120);
        }
        while (settles.length) {
          const now = settles.shift() as number;
          const before = prev.pend;
          const decision = docSizeDecision(prev, { raw: 4800 + 1500 * j, inner: prev.height, flow: 0, dirty: false, vpRead: false, now }, LIVE);
          prev = decision.state;
          if (prev.pend && !before && !decision.report) settles.push(now + 440);
        }
        // Let the Studio's resize to the last report land.
        prev = docSizeDecision(prev, { raw: 4800 + 1500 * j, inner: prev.height, flow: 0, dirty: false, vpRead: false, now: at + 2600 }, LIVE).state;
        expect(prev.height).toBe(4800 + 1500 * j);
        expect(prev).toMatchObject({ inner: prev.height, pend: false });
      }
      expect(prev).toMatchObject({ height: 10800, echo: 0, k: 0, steps: 3, pend: false });
      // N11: idle re-reads after the echo window never set pend again, so no settle timer is re-armed.
      let armed = 0;
      for (let n = 1; n <= 10; n++) {
        const before = prev.pend;
        const decision = docSizeDecision(prev, { raw: 10800, inner: 10800, flow: 10800, dirty: false, vpRead: false, now: 15000 + 400 * n }, LIVE);
        expect(decision).toMatchObject({ report: false, rebase: false });
        prev = decision.state;
        expect(prev.pend).toBe(false);
        if (prev.pend && !before) armed++;
      }
      expect(armed).toBe(0);
    }
  });

  /**
   * The shipped syncInner() / viewportRead() / vpEchoMatch() / onMutations() / spy() against a fake DOM and a
   * fake MutationObserver queue. A page viewport-height read within 2s of a frame expansion is a frame echo
   * (vpEchoAt) only if the page then writes a height that tracks the read value and inserts no rendered node:
   * in the same task (case 1, the microtask flush) or later (case 2, vpAt / vpVal / vpDelta / vpSheets). <html> keeps
   * no own props (N14).
   */
  function echoHarness() {
    const bridge = readFileSync(join(import.meta.dir, "../public/preview-bridge.js"), "utf8").replace(/\r\n/g, "\n");
    // A one-line helper (vpClr / vpQ) ends on its own line; any other function at the next "\n}\n".
    const pick = (name: string) => {
      const at = bridge.indexOf(`\nfunction ${name}(`), eol = bridge.indexOf("\n", at + 1);
      return bridge.slice(at, bridge.slice(at, eol).endsWith("}") ? eol + 1 : bridge.indexOf("\n}\n", at) + 3);
    };
    const varsAt = bridge.indexOf("\nvar vpTask = false");
    const vars = bridge.slice(varsAt, bridge.indexOf("\nfunction syncInner(", varsAt));
    // One page style sheet; insertRule() adds a CSSOM rule (no mutation record), as CSS-in-JS libraries do.
    const env: any = { now: 50000, inner: 900, raw: 3500, sheets: [[".base { color: red; }"]], layouts: 0, scans: 0, dirty: 0, queue: [] as any[] };
    const doc: any = { base: { mode: "full" }, last: null, observer: { takeRecords: () => env.queue.splice(0) } };
    class FakeElement {}
    Object.defineProperty(FakeElement.prototype, "clientHeight", { get() { return env.inner; }, enumerable: true, configurable: true });
    const html = new FakeElement();
    const other = new FakeElement();
    const win: any = {};
    let assigned = 0;
    Object.defineProperty(win, "innerHeight", { get() { return env.inner; }, set(v) { assigned = v; }, enumerable: true, configurable: true });
    const nativeClient = Object.getOwnPropertyDescriptor(FakeElement.prototype, "clientHeight")!.get;
    // One CSSStyleSheet object per rules array, as document.styleSheets keeps the same object for a <style> (vpSheetLen keys).
    const sheets = new WeakMap<string[], any>();
    const sheetOf = (rules: string[]) => {
      if (!sheets.has(rules)) sheets.set(rules, { get cssRules() { return rules.map((cssText) => ({ cssText })); } });
      return sheets.get(rules);
    };
    const h = new Function("doc", "document", "Date", "readDocHeight", "readInnerHeight", "sheetSignature", "styleSheets", "markDirty",
      `${vars}\n${["syncInner", "vpClr", "vpQ", "viewportRead", "inBand", "styleLengths", "heightStep", "cssMatchesVp", "vpEchoMatch", "eachRule", "onMutations", "spy", "resetEcho"].map(pick).join("")}
      return { spy: spy, onMutations: onMutations, vpEchoMatch: vpEchoMatch, heightStep: heightStep, syncInner: syncInner, resetEcho: resetEcho, eachRule: eachRule,
        state: function () { return { vpTask: vpTask, vpEchoAt: vpEchoAt, vpAt: vpAt, slideAt: slideAt, curInner: curInner, prevInner: prevInner, innerGrewAt: innerGrewAt,
          vpSheets: vpSheets, vpTexts: vpTexts, vpSheetLen: vpSheetLen, vpEchoEl: vpEchoEl, vpSameAt: vpSameAt, vpAnyTask: vpAnyTask }; },
        notHero: function (target) { return vpNotHero.has(target); },
        notAffine: function (target) { return vpNotAffine.has(target); },
        aff: function (target) { return vpAff.get(target); },
        absorbed: function (at) { var rd = readDocHeight(); doc.last = { raw: rd.raw, flow: rd.flow, vpAbsAt: at }; },
        user: function (task) { userTask = task; },
        asset: function (task) { assetTask = task; },
        resize: function (task) { rsTask = task; },
        reset: function () { curInner = prevInner = readInnerHeight(); innerGrewAt = vpAt = vpEchoAt = slideAt = 0; } };`,
    )(doc, { documentElement: html }, { now: () => env.now }, () => (env.layouts++, { raw: env.raw, flow: env.flow ?? env.raw }), () => env.inner,
      () => env.sheets.map((rules: string[]) => rules.length).join(","),
      () => (env.scans++, env.sheets.map(sheetOf)), () => env.dirty++);
    expect(h.spy(FakeElement.prototype, "clientHeight", true)).toBe(nativeClient);
    h.spy(win, "innerHeight");
    h.reset(); // configureDoc / measureDoc(reset): the frame is at the 900px preset
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    // The Studio expands the frame to a report; the bridge has measured the page at env.raw.
    const grow = (to: number, from?: number) => {
      env.now += 30;
      if (from !== undefined) {
        env.inner = from;
        h.syncInner();
      }
      env.inner = to;
      h.syncInner();
      doc.last = { raw: env.raw, flow: env.flow ?? env.raw };
    };
    const el = (style: string, nodeName = "DIV") => ({ nodeName, style, getAttribute: () => style });
    const styleRec = (target: any, oldValue: string | null) => ({ type: "attributes", attributeName: "style", target, oldValue, addedNodes: [] });
    const attrRec = (name: string) => ({ type: "attributes", attributeName: name, target: el(""), oldValue: "", addedNodes: [] });
    const append = (...names: string[]) => ({ type: "childList", target: { nodeName: "MAIN" }, addedNodes: names.map((nodeName) => ({ nodeName })) });
    const styleText = (css: string) => ({ type: "childList", target: { nodeName: "STYLE", textContent: css }, addedNodes: [{ nodeName: "#text" }] });
    const insertRule = (css: string) => env.sheets[0].push(css);
    return { bridge, env, doc, h, html, other, win, flush, grow, el, styleRec, attrRec, append, styleText, insertRule, sheetOf, assigned: () => assigned, nativeClient };
  }

  test("the viewport spy keeps <html> free of own props (N14) and never forces a layout for idle reads (N18)", async () => {
    const { env, doc, h, html, other, win, flush, grow, assigned } = echoHarness();
    expect(Object.keys(html)).toEqual([]);
    expect(JSON.stringify(html)).toBe("{}");
    expect(Object.prototype.hasOwnProperty.call(html, "clientHeight")).toBe(false);
    expect([...(function* () { for (const key in html) yield key; })()]).toEqual(["clientHeight"]);
    expect([(html as any).clientHeight, (other as any).clientHeight, win.innerHeight]).toEqual([900, 900, 900]);
    win.innerHeight = 5;
    expect(assigned()).toBe(5);
    // N18: before any frame expansion, a poll / rAF loop reads without a layout and arms nothing.
    for (let i = 0; i < 20; i++) {
      env.now += 16;
      void win.innerHeight;
      void (html as any).clientHeight;
    }
    await flush();
    expect(env.layouts).toBe(0);
    expect(h.state()).toMatchObject({ vpTask: false, vpAt: 0, innerGrewAt: 0 });
    // Non-root clientHeight and Fixed-mode reads are not viewport reads at all.
    grow(4220);
    void (other as any).clientHeight;
    doc.base.mode = "fixed";
    void win.innerHeight;
    doc.base.mode = "full";
    expect(env.layouts).toBe(0);
    // Inside 2s of the expansion a read arms the check (one layout per task) ...
    env.now += 100;
    void win.innerHeight;
    void win.innerHeight;
    expect(h.state()).toMatchObject({ vpTask: true, vpAt: env.now });
    await flush();
    expect(env.layouts).toBe(2);
    // ... and 2s after it, the same loop is free again; so is a read in the input's own callback.
    env.now += 2000;
    const before = env.layouts;
    for (let i = 0; i < 10; i++) {
      env.now += 16;
      void win.innerHeight;
    }
    grow(4800);
    const armedAt = h.state().vpAt;
    h.user(true); // a click / key handler reading the viewport
    void win.innerHeight;
    await flush();
    h.user(false);
    expect(env.layouts).toBe(before);
    expect(h.state().vpAt).toBe(armedAt);
    // A frame shrink (a rebase to the preset) resets the delta: no echo check until it grows again.
    env.now += 100;
    env.inner = 900;
    h.syncInner();
    expect(h.state()).toMatchObject({ curInner: 900, prevInner: 900 });
    void win.innerHeight;
    await flush();
    expect(env.layouts).toBe(before);
    // The getter survives a throwing echo check (a page that breaks Promise.prototype.then).
    grow(1500);
    env.now += 100;
    const then = Promise.prototype.then;
    Promise.prototype.then = function () { throw new Error("tampered"); } as any;
    try {
      expect(win.innerHeight).toBe(1500);
    } finally {
      Promise.prototype.then = then;
    }
    // ... and the same-task flag is not left set when its microtask cannot be queued (idle writes are still marked).
    expect(h.state()).toMatchObject({ vpTask: false, vpAt: env.now, vpAnyTask: 0 });
  });

  test("case 1: a read followed by an append is page growth (B7); a read followed by a viewport-derived height write is a frame echo", async () => {
    const { env, h, win, flush, grow, el, styleRec, attrRec, append, styleText, insertRule } = echoHarness();
    const task = async (body: () => void) => {
      env.now += 100;
      void win.innerHeight;
      body();
      await flush();
      return h.state().vpEchoAt;
    };
    grow(4220);
    // Chat / feed: "near bottom?" check, then append a 600px block.
    expect(await task(() => { env.queue.push(append("DIV")); env.raw += 600; })).toBe(0);
    // MutationObserver caption loader: img.after(caption) sized with style.height = "100px".
    expect(await task(() => { env.queue.push(append("DIV"), styleRec(el("height: 100px;"), null)); env.raw += 100; })).toBe(0);
    // A hero that writes 0.8 x innerHeight in the same task, but also appends a node: still rendered content.
    expect(await task(() => { env.queue.push(styleRec(el("height: 3376px;"), "height: 720px;"), append("P")); env.raw += 2656; })).toBe(0);
    // AOS-like class / data-* toggles with unrelated growth.
    expect(await task(() => { env.queue.push(attrRec("class"), attrRec("data-aos")); env.raw += 600; })).toBe(0);
    // Growth with no records at all (an image decoded meanwhile) and no style sheet change.
    expect(await task(() => { env.raw += 600; })).toBe(0);
    expect(h.state().vpAt).toBeGreaterThan(0);
    // Synchronous heroes: inline height, min-height, a --vh custom property, a <style> rule, sheet.insertRule.
    const echoes: [string, () => void][] = [
      ["style.height", () => { env.queue.push(styleRec(el("height: 3376px;"), "height: 720px;")); env.raw += 2656; }],
      ["style.minHeight", () => { env.queue.push(styleRec(el("min-height: 4220px;"), "min-height: 900px;")); env.raw += 3320; }],
      ["--vh", () => { env.queue.push(styleRec(el("--vh: 42.2px;", "HTML"), "--vh: 9px;")); env.raw += 2656; }],
      ["<style>", () => { env.queue.push(styleText(".hero.tall{height:3376px}"), attrRec("class")); env.raw += 2656; }],
      ["insertRule", () => { insertRule(".hero.t1 { height: 3376px; }"); env.raw += 2656; }],
    ];
    for (const [name, body] of echoes) {
      env.sheets = [[".base { color: red; }"]];
      grow(4220, 900);
      const at = await task(body);
      expect([name, at]).toEqual([name, env.now]);
      expect(h.state().vpAt).toBe(0);
      expect(h.state().vpTask).toBe(false);
    }
    // A hero write that grows the page by <= 2px is not an echo.
    const last = h.state().vpEchoAt;
    expect(await task(() => { env.queue.push(styleRec(el("height: 3377px;"), "height: 3376px;")); env.raw += 1; })).toBe(last);
  });

  test("case 2: a later write that tracks the read value is a frame echo; rAF height animations, opacity and appends are not (B8, N15)", () => {
    const { env, doc, h, win, grow, el, styleRec, append, styleText, attrRec, insertRule } = echoHarness();
    const arm = (to: number, from?: number) => {
      grow(to, from);
      env.now += 20;
      void win.innerHeight; // a passive `resize` reader or the debounced hero capturing innerHeight
      env.queue.splice(0);
      return Promise.resolve().then(() => undefined);
    };
    const later = (ms: number, records: any[], grew: number) => {
      env.now += ms;
      env.raw += grew;
      h.onMutations(records);
      return h.state().vpEchoAt;
    };
    return (async () => {
      // B8: a jQuery slideDown-style accordion (inline style.height per animation frame, 0 -> 1500px)
      // while the frame follows it in 300px (600ms) or 72px (2.5s) throttled steps.
      for (const [frame, step] of [[300, 40], [72, 10]]) {
        let height = 0;
        env.raw = 3900;
        await arm(3900, 3300);
        while (height < 1500) {
          await arm(env.inner + frame);
          for (let f = 0; f < frame / step && height < 1500; f++) {
            const next = Math.min(1500, height + step);
            expect(later(16, [styleRec(el(`height: ${next}px; overflow: hidden;`), `height: ${height}px; overflow: hidden;`)], next - height)).toBe(0);
            height = next;
          }
        }
      }
      // Those slide steps are recorded as the page's own growth (slideAt); viewport-derived writes are not.
      expect(h.state().slideAt).toBe(env.now);
      // An adaptive-height carousel tweening 1,600 -> 2,000px (above 0.35 x the frame): each frame's step is a
      // small share of the throttled frame expansion, so it is not a viewport-derived write either.
      env.raw = 4000;
      await arm(4000, 3900);
      for (let px = 1620; px <= 2000; px += 20) {
        if ((px - 1600) % 100 === 0) await arm(env.inner + 100);
        expect(later(16, [styleRec(el(`height: ${px}px;`), `height: ${px - 20}px;`)], 20)).toBe(0);
      }
      // An opacity animation on a fixed-height card while images grow the page.
      await arm(env.inner + 600);
      for (let f = 1; f <= 30; f++) {
        expect(later(16, [styleRec(el(`height: 600px; opacity: ${f / 30};`), `height: 600px; opacity: ${(f - 1) / 30};`)], 20)).toBe(0);
      }
      // An append, and a height write in the input's own task (a click handler sizing a panel): never an
      // echo, and the check stays armed for a later write from a timer.
      await arm(5700, 5100);
      expect(later(50, [append("DIV")], 600)).toBe(0);
      h.user(true);
      expect(later(5, [styleRec(el("height: 4560px;"), "height: 4080px;")], 480)).toBe(0);
      expect(h.state().vpAt).toBeGreaterThan(0);
      h.user(false);
      expect(later(300, [styleRec(el("height: 4560px;"), "height: 4080px;")], 480)).toBe(env.now);

      // Debounced heroes that captured innerHeight in `resize` (or re-read it in a timer) and write later.
      env.raw = 4220;
      const heroes: [string, () => any[]][] = [
        ["style.height 0.8x", () => [styleRec(el("height: 5501px;"), "height: 3376px;")]],
        ["style.minHeight 1.0x", () => [styleRec(el("min-height: 6876px;"), "min-height: 4220px;")]],
        ["--vh", () => [styleRec(el("--vh: 68.76px;", "HTML"), "--vh: 42.2px;")]],
        ["--app-height", () => [styleRec(el("color: red; --app-height: 6876px;", "HTML"), "color: red; --app-height: 4220px;")]],
        ["<style>", () => [styleText(".hero.tall{height:5501px}"), attrRec("class")]],
        ["insertRule + class", () => { insertRule(".hero.t2 { height: 5501px; }"); return [attrRec("class")]; }],
      ];
      for (const [name, records] of heroes) {
        await arm(6876, 4220);
        const slideAt = h.state().slideAt;
        // N15: the user clicks meanwhile (other tasks), which neither clears nor blocks the check.
        h.user(true);
        h.user(false);
        const at = later(400, records(), 2125);
        expect([name, at]).toEqual([name, env.now]);
        expect(h.state()).toMatchObject({ vpAt: 0, slideAt });
      }
      // A rAF-delayed write after a timer re-read (setTimeout -> requestAnimationFrame) is the same echo.
      await arm(4220, 900);
      env.now += 400;
      void win.innerHeight;
      await Promise.resolve();
      expect(later(16, [styleRec(el("height: 3376px;"), "height: 720px;")], 2656)).toBe(env.now);
      // The check expires 1.5s after the read.
      await arm(6876, 4220);
      expect(later(1600, [styleRec(el("height: 5501px;"), "height: 3376px;")], 2125)).not.toBe(env.now);
      expect(h.state().vpAt).toBe(0);
      expect(env.dirty).toBeGreaterThan(0);
      expect(doc.observer.takeRecords()).toEqual([]);
    })();
  });

  test("B9 / B10: an inline height step is a frame echo only when it tracks the viewport as r x V - C (spacer, chunks are not)", () => {
    const { h, el, styleRec } = echoHarness();
    const step = (now: string, was: string | null, V: number, dV: number) => h.heightStep(styleRec(el(now), was), V, dV);
    const echo = (now: string, was: string | null, V: number, dV: number, dRaw: number) => h.vpEchoMatch([styleRec(el(now), was)], V, dV, dRaw, "1");
    // Data-driven steps: each +600px (or +300px) equals the frame's previous growth dV, and n / V is in the band, but n is
    // neither proportional to V nor r x V - C with a header offset C = (n - o) / dV x V - n in [-2, 600]px. They are the
    // page's own growth (1), never a confirmed echo.
    const own: [string, string, string, number, number][] = [
      ["window-scroller spacer (1,240 + n x 600), C = 640", "height: 4200px;", "height: 3600px;", 4840, 600],
      ["spacer, read in the timer callback, C = 680", "height: 4200px;", "height: 3600px;", 4880, 600],
      ["mixed-case spacer (N23)", "HEIGHT: 4200px;", "height: 3600px;", 4880, 600],
      ["spacer under a 0px header, C = -600", "height: 4200px;", "height: 3600px;", 3600, 600],
      ["3,000px box revealed in 300px chunks (3,900 + n), C = 3,300", "height: 2700px;", "height: 2400px;", 6000, 300],
      ["n / V at the band edge, step share 0.34 (< 0.35)", "height: 1800px;", "height: 1460px;", 5000, 1000],
      ["one-shot 0 -> 1,500px while the frame grew 72px", "height: 1500px;", "height: 0px;", 3972, 72],
      // B12: the first write of a spacer / masonry on a page that starts a little taller than the preset (900 -> 1,000px or
      // 900 -> 1,200px): a first inline height is an echo only after a frame step of at least V / 2 (B5: 900 -> 4,220px).
      ["first spacer step 0 -> 600px after a 900 -> 1,000px frame step (B12)", "height: 600px;", "height: 0px;", 1000, 100],
      ["first masonry step, no old style, after 900 -> 1,200px (B12)", "height: 600px;", null, 1200, 300],
      ["first write just under dV = V / 2", "height: 3376px;", "height: 0px;", 4220, 2109],
    ];
    for (const [name, now, was, V, dV] of own) {
      expect([name, step(now, was, V, dV)]).toEqual([name, 1]);
      expect([name, echo(now, was, V, dV, dV)]).toEqual([name, false]);
    }
    // Viewport-derived heroes: round(r x V) after round(r x (V - dV)), r x V - C (B10: a header or nav offset), any start
    // from 0, mixed-case property names.
    const heroes: [string, string, string | null, number, number][] = [
      ["0.8x", "height: 5501px;", "height: 3376px;", 6876, 2656],
      ["1.0x min-height", "min-height: 6876px;", "min-height: 4220px;", 6876, 2656],
      ["V - 64", "height: 6812px;", "height: 4156px;", 6876, 2656],
      ["V - 120, first step from the 900px preset", "height: 4160px;", "height: 780px;", 4280, 3380],
      ["V - 120", "height: 7540px;", "height: 4160px;", 7660, 3380],
      ["V - 400, first step from the 900px preset", "height: 3600px;", "height: 500px;", 4000, 3100],
      ["V - 400", "height: 9800px;", "height: 6700px;", 10200, 3100],
      ["min-height V - 400", "min-height: 12900px;", "min-height: 9800px;", 13300, 3100],
      ["0.8 x V - 200", "height: 5301px;", "height: 3176px;", 6876, 2656],
      ["0.8x, a 1px rounding step on a 41px frame step", "height: 8000px;", "height: 7968px;", 10000, 41],
      ["0.8x from 0px (B5)", "height: 3376px;", "height: 0px;", 4220, 3320],
      ["0.8x from 0px at dV = V / 2", "height: 3376px;", "height: 0px;", 4220, 2110],
      ["0.8x, no old style", "height: 3376px;", null, 4220, 3320],
      ["mixed case", "HEIGHT: 5501px;", "height: 3376px;", 6876, 2656],
      ["--vh", "--vh: 68.76px;", "--vh: 42.2px;", 6876, 2656],
      // Content outside the element equal to the step (H === C), or a masonry #grid while the frame follows it
      // (V - 300): one write cannot tell them from a hero. The vpSame give-back returns them once the element keeps
      // growing without a frame expansion (B11), and img.onload writes never count (assetTask).
      ["H === C spacer", "height: 4240px;", "height: 3640px;", 4240, 600],
      ["masonry #grid (600 + y + 300), C = 300", "height: 2400px;", "height: 1800px;", 2700, 600],
    ];
    for (const [name, now, was, V, dV] of heroes) {
      expect([name, step(now, was, V, dV)]).toEqual([name, 2]);
      expect([name, echo(now, was, V, dV, dV)]).toEqual([name, true]);
    }
  });

  test("N19 / N20 / B10 / N21: inherited keys never count; new CSS text or CSSOM rules confirm an echo only with a viewport-proportional length", async () => {
    const { env, h, win, grow, flush, el, styleRec, styleText, attrRec, insertRule } = echoHarness();
    const proto = Object.prototype as any;
    proto["--x"] = 42.2;
    proto.height = 5000;
    try {
      expect(h.heightStep(styleRec(el("color: red;"), "color: blue;"), 4220, 5)).toBe(0);
      expect(h.vpEchoMatch([styleRec(el("color: red;"), "color: blue;")], 4220, 5, 600, "1")).toBe(false);
      expect(h.vpEchoMatch([styleRec(el("opacity: 1; height: 600px;"), "opacity: 0.5; height: 600px;")], 4220, 5, 600, "1")).toBe(false);
    } finally {
      delete proto["--x"];
      delete proto.height;
    }
    const match = (records: any[], V: number, dV: number, dRaw: number) => {
      const result = h.vpEchoMatch(records, V, dV, dRaw, "1");
      env.sheets = [[".base { color: red; }"]];
      return result;
    };
    // CSS-in-JS state changes from a timer (rule + class, no new nodes): fixed heights and display toggles.
    insertRule(".panel.open { height: 1800px; }");
    expect(match([attrRec("class")], 2100, 600, 600)).toBe(false);
    insertRule(".panel.open { display: block; }");
    expect(match([attrRec("class")], 2100, 600, 600)).toBe(false);
    insertRule(".box.s3 { display: block; height: 1800px; }");
    expect(match([attrRec("class")], 2700, 600, 600)).toBe(false);
    expect(match([styleText(".panel{height:1800px}"), attrRec("class")], 2100, 600, 600)).toBe(false);
    expect(match([styleText(".open{display:block}"), attrRec("class")], 6876, 2656, 2125)).toBe(false);
    // Viewport-derived heroes through a <style> text, an added <style>, a text node edit and insertRule (appended or first).
    expect(match([styleText(".hero.tall{height:5501px}"), attrRec("class")], 6876, 2656, 2125)).toBe(true);
    expect(match([{ type: "childList", target: { nodeName: "HEAD" }, addedNodes: [{ nodeName: "STYLE", textContent: ":root{--vh:68.76px}" }] }], 6876, 2656, 2125)).toBe(true);
    expect(match([{ type: "characterData", target: { nodeName: "#text", parentNode: { nodeName: "STYLE", textContent: ".hero { min-height: 6876px }" } } }], 6876, 2656, 2656)).toBe(true);
    insertRule(".hero.t2 { height: 5501px; }");
    expect(match([attrRec("class")], 6876, 2656, 2125)).toBe(true);
    env.sheets[0].unshift(".hero.t3 { height: 5501px; }");
    expect(match([attrRec("class")], 6876, 2656, 2125)).toBe(true);
    // A rule-count change with no new rule (a removed rule, prevSheets "2") is not an echo.
    expect(h.vpEchoMatch([attrRec("class")], 6876, 2656, 2125, "2")).toBe(false);
    // An appended rendered node vetoes even a matching hero write in the same batch (B7).
    expect(match([styleRec(el("height: 3376px;"), "height: 720px;"), { type: "childList", target: { nodeName: "MAIN" }, addedNodes: [{ nodeName: "DIV" }] }], 4220, 3320, 3256)).toBe(false);

    // B10(b) / N21: the viewport read snapshots every rule text; a later write is checked against the rules that are new
    // since then, wherever they were inserted (mid-sheet, in a sheet shifted by a prepended <style>).
    const snapshot = async (sheets: string[][]) => {
      await flush();
      h.resetEcho(); // measureDoc(reset) / configureDoc: a fresh configuration drops the cached rule texts
      env.sheets = sheets;
      grow(6876, 4220);
      env.now += 20;
      void win.innerHeight;
      const { vpSheets, vpTexts, vpSheetLen } = h.state();
      expect(vpSheets).toBe(sheets.map((rules) => rules.length).join(","));
      expect([...vpTexts]).toEqual(sheets.flatMap((rules) => (rules.length > 4097 ? [...rules.slice(0, 4096), rules[rules.length - 1]] : rules)));
      return (records: any[], V: number, dV: number, dRaw: number) => h.vpEchoMatch(records, V, dV, dRaw, vpSheets, vpTexts, vpSheetLen);
    };
    let since = await snapshot([[".a { color: red; }", ".b { color: blue; }"]]);
    env.sheets[0].splice(1, 0, ".hero.t4 { height: 5501px; }"); // insertRule(rule, 1): index 1 of 3
    expect(since([attrRec("class")], 6876, 2656, 2125)).toBe(true);
    since = await snapshot([[".a { color: red; }", ".b { color: blue; }"]]);
    env.sheets[0].splice(1, 0, ".box.s3 { display: block; height: 1800px; }");
    expect(since([attrRec("class")], 2700, 600, 600)).toBe(false);
    // A viewport-proportional rule that existed before the read is the previous echo, not this write.
    since = await snapshot([[".a { color: red; }", ".hero.t5 { height: 5501px; }"]]);
    env.sheets[0].unshift(".c { color: green; }");
    expect(since([attrRec("class")], 6876, 2656, 2125)).toBe(false);
    // N21: a <style> prepended before the existing sheets shifts every index; the hero rule lands in the old first sheet.
    since = await snapshot([[".b1 { color: red; }"], [".a1 {}", ".a2 {}", ".a3 {}", ".a4 {}", ".a5 {}"]]);
    env.sheets = [[".s { color: blue; }"], [".b1 { color: red; }", ".hero.t6 { height: 5501px; }"], [".a1 {}", ".a2 {}", ".a3 {}", ".a4 {}", ".a5 {}"]];
    expect(since([attrRec("class")], 6876, 2656, 2125)).toBe(true);
    // B10(b) residual: a 400-rule sheet (styled-components / emotion speedy mode) gets the hero rule at index 300, past the
    // old 256-rule cap: every rule is read, so the exact diff finds it. A fixed-height rule there stays page growth.
    const sheet400 = Array.from({ length: 400 }, (_, i) => `.r${i} { color: red; }`);
    since = await snapshot([sheet400.slice()]);
    expect(h.state().vpTexts.size).toBe(400);
    env.sheets[0].splice(300, 0, ".hero.t7 { height: 5501px; }");
    expect(since([attrRec("class")], 6876, 2656, 2125)).toBe(true);
    since = await snapshot([sheet400.slice()]);
    env.sheets[0].splice(300, 0, ".box.s9 { display: block; height: 1800px; }");
    expect(since([attrRec("class")], 2700, 600, 600)).toBe(false);
    // Past 4,096 rules a sheet is capped (rules 0..4095 + the last one). A rule inserted beyond the cap cannot be read, so
    // a capped sheet whose rule count changed counts as an echo when the page grew by a viewport share (dRaw / dV in the
    // band), and not otherwise.
    const sheet4100 = Array.from({ length: 4100 }, (_, i) => `.r${i} { color: red; }`);
    since = await snapshot([sheet4100.slice()]);
    expect(h.state().vpTexts.size).toBe(4097);
    env.sheets[0].splice(4097, 0, ".x { color: blue; }"); // a rule the scan cannot see
    expect(since([attrRec("class")], 6876, 2656, 2125)).toBe(true);
    expect(since([attrRec("class")], 6876, 2656, 60)).toBe(false);
    expect(h.eachRule(() => {})).toBeTruthy();
    env.sheets = [sheet400.slice()];
    expect(h.eachRule(() => {})).toBeFalsy();
    await flush();
  });

  test("N25: a hot viewport read re-reads the rule texts only when the sheet signature changed; resetEcho drops the cache", async () => {
    const { env, h, win, grow, flush, insertRule } = echoHarness();
    env.sheets = [Array.from({ length: 300 }, (_, i) => `.r${i} { color: red; }`), [".a {}"]];
    const read = async () => {
      env.now += 16;
      void win.innerHeight; // a rAF / poll reader inside the 2s after a frame expansion
      await flush();
    };
    grow(4220);
    await read();
    expect([env.scans, h.state().vpTexts.size]).toEqual([1, 301]);
    const texts = h.state().vpTexts;
    for (let i = 0; i < 20; i++) await read();
    expect(env.scans).toBe(1);
    expect(h.state().vpTexts).toBe(texts);
    expect(h.state().vpSheets).toBe("300,1");
    // A new rule changes the signature: the next read takes a new snapshot that holds it.
    insertRule(".hero.t1 { height: 3376px; }");
    await read();
    expect([env.scans, h.state().vpSheets, h.state().vpTexts.has(".hero.t1 { height: 3376px; }")]).toEqual([2, "301,1", true]);
    await read();
    expect(env.scans).toBe(2);
    // configureDoc / measureDoc(reset) drop the cache.
    h.resetEcho();
    expect(h.state().vpTexts).toBeNull();
    grow(6876);
    await read();
    expect(env.scans).toBe(3);
  });

  test("B10(a): img.onload writes (masonry) are never echoes: an asset task ignores reads and skips the later-write check", async () => {
    const { env, h, win, grow, flush, el, styleRec } = echoHarness();
    grow(2700, 2100);
    env.now += 20;
    h.asset(true); // a read inside an img load task arms nothing
    void win.innerHeight;
    expect(h.state()).toMatchObject({ vpTask: false, vpAt: 0 });
    h.asset(false);
    void win.innerHeight; // a passive resize reader
    await flush();
    const armed = h.state().vpAt;
    expect(armed).toBe(env.now);
    // The masonry #grid write in the next image's load listener: V - 300 (an affine hero shape), but an asset task.
    env.now += 350;
    env.raw += 600;
    h.asset(true);
    h.onMutations([styleRec(el("height: 2400px;"), "height: 1800px;")]);
    h.asset(false);
    expect(h.state()).toMatchObject({ vpEchoAt: 0, vpAt: armed });
    // The same write from a timer is an echo candidate (the vpSame give-back returns it later, B11).
    h.onMutations([styleRec(el("height: 2400px;"), "height: 1800px;")]);
    expect(h.state().vpEchoAt).toBe(env.now);
  });

  test("B11: only the absorbed echo's element growing again without a frame expansion sets vpSame and leaves the hero set", async () => {
    const { env, doc, h, win, grow, flush, styleRec } = echoHarness();
    const node = (style: string) => { const t: any = { nodeName: "DIV", style }; t.getAttribute = () => t.style; return t; };
    const write = (t: any, now: string) => { const was = t.style; t.style = now; return styleRec(t, was); };
    const arm = async (to: number, from: number) => {
      grow(to, from);
      env.now += 20;
      void win.innerHeight;
      await flush();
    };
    // H === C spacer (600px header + n x 600px every 350ms): step 6 tracks the frame (n === V) -> a confirmed echo.
    const spacer = node("height: 3000px;"), other = node("height: 600px;");
    env.raw = 3600;
    await arm(3600, 3000);
    env.now += 330;
    env.raw += 600;
    h.onMutations([write(spacer, "height: 3600px;")]);
    expect(h.state()).toMatchObject({ vpEchoAt: env.now, vpEchoEl: spacer, vpSameAt: 0 });
    // measureDoc absorbs it (steps spent); no frame expansion follows.
    env.now += 120;
    h.absorbed(env.now);
    const absorbedAt = env.now;
    // Unrelated growth on another element (a panel, a gallery tile): the page's own growth, but not vpSame.
    env.now += 100;
    h.onMutations([write(other, "height: 1200px;")]);
    expect(h.state()).toMatchObject({ slideAt: env.now, vpSameAt: 0 });
    expect(h.notHero(other)).toBe(false);
    // Step 7 of the same spacer, with the frame still at 3,600px: V - 600, not a viewport write -> vpSame.
    env.now += 250;
    env.raw += 600;
    h.onMutations([write(spacer, "height: 4200px;")]);
    expect(h.state()).toMatchObject({ vpSameAt: env.now, vpEchoAt: absorbedAt - 120 });
    expect(h.notHero(spacer)).toBe(true);
    // From now on its steps are never echoes, even one that equals the frame (H === C), also once another element's echo
    // has replaced vpEchoEl.
    spacer.style = "height: 4800px;";
    expect(h.heightStep(styleRec(spacer, "height: 4200px;"), 4800, 600)).toBe(1);
    const twin = node("height: 4200px;");
    env.raw = 4800;
    await arm(4800, 4200);
    env.now += 330;
    env.raw += 600;
    h.onMutations([write(twin, "height: 4800px;")]);
    expect(h.state()).toMatchObject({ vpEchoAt: env.now, vpEchoEl: twin });
    expect(h.heightStep(styleRec(spacer, "height: 4200px;"), 4800, 600)).toBe(1);
    // The echo's element growing after a frame expansion (unrelated blocks grew the frame 4,800 -> 6,000px) is not vpSame.
    const twinAbsorbedAt = env.now + 120;
    env.now += 400;
    grow(5400);
    grow(6000);
    h.absorbed(twinAbsorbedAt); // grow() replaced doc.last; keep the absorption time
    env.now += 100;
    h.onMutations([write(twin, "height: 5400px;")]);
    expect(h.state().slideAt).toBe(env.now);
    expect(h.notHero(twin)).toBe(false);

    // A debounced hero: its 4th write is absorbed; a block grows the frame twice before the hero re-reads, so its next
    // write is not proportional to the last frame step (1). The frame grew after the absorption: never vpSame.
    const hero = node("height: 7201px;");
    env.raw = 10701;
    await arm(10701, 9001);
    env.now += 400;
    env.raw += 1360;
    h.onMutations([write(hero, "height: 8561px;")]);
    expect(h.state()).toMatchObject({ vpEchoAt: env.now, vpEchoEl: hero });
    env.now += 120;
    const heroAbsorbedAt = env.now;
    const sameAt = h.state().vpSameAt;
    grow(11301);
    grow(11901);
    h.absorbed(heroAbsorbedAt); // grow() replaced doc.last
    env.now += 400;
    const slideAt = h.state().slideAt;
    h.onMutations([write(hero, "height: 9521px;")]);
    expect(h.state()).toMatchObject({ vpSameAt: sameAt, slideAt });
    expect(h.notHero(hero)).toBe(false);
    // Its step is measured from the frame height of its own last echo (10,701px), not the last 600px frame step.
    expect(h.heightStep(styleRec(hero, "height: 8561px;"), 11901, 600)).toBe(2);
    expect(h.heightStep(styleRec(node("height: 9521px;"), "height: 8561px;"), 11901, 1200)).toBe(2);
    // 1.5s after the absorption the element no longer matters.
    const late = node("height: 3000px;");
    env.raw = 3600;
    await arm(3600, 3000);
    env.now += 330;
    env.raw += 600;
    h.onMutations([write(late, "height: 3600px;")]);
    env.now += 120;
    h.absorbed(env.now);
    env.now += 1510; // 1.5s after the absorption, 1.98s after the frame expansion
    h.onMutations([write(late, "height: 4200px;")]);
    expect(h.notHero(late)).toBe(false);
    expect(doc.last.vpAbsAt).toBeLessThan(env.now - 1500);
    // B12 / B19: 2s after the last frame expansion, an element that grows with no viewport read in its task is data-driven
    // content: it loses the affine hero shape for good (not the hero set).
    env.now += 30;
    env.raw += 600;
    h.onMutations([write(late, "height: 4800px;")]);
    expect([h.notAffine(late), h.notHero(late)]).toEqual([true, false]);
  });

  test("B12 / B14 / B16 / B18 / B19: an idle write with no viewport read in its task drops the affine hero shape for good; a hero that read innerHeight keeps it", async () => {
    const { env, doc, h, win, grow, flush, styleRec } = echoHarness();
    const node = (style: string | null) => { const t: any = { nodeName: "DIV", style }; t.getAttribute = () => t.style; return t; };
    const write = (t: any, now: string) => { const was = t.style; t.style = now; return styleRec(t, was); };
    // measureDoc(reset) measured the 900px preset page; no frame expansion yet (innerGrewAt === 0): every write is idle.
    doc.last = { raw: 900, flow: 900 };
    expect(h.state()).toMatchObject({ innerGrewAt: 0, vpAnyTask: 0 });
    // B14 / B16 / B18: a hero reads innerHeight and writes innerHeight - 400 in the same task (`.rest{height:100vh}` or 1,200px
    // of content, an empty banner): vpAnyTask is set until the task's microtasks drain, so it never leaves the affine shape.
    const hero = node(null);
    let layouts = env.layouts;
    void win.innerHeight;
    expect(h.state().vpAnyTask).toBe(1);
    h.onMutations([write(hero, "height: 500px;")]);
    expect([h.notAffine(hero), h.notHero(hero), h.state().slideAt]).toEqual([false, false, env.now]);
    // N18 / N33: neither the idle read nor the idle write forces a layout.
    expect(env.layouts).toBe(layouts);
    // The flag outlives one microtask (the MutationObserver callback queued after the read) and is cleared after two.
    await Promise.resolve();
    expect(h.state().vpAnyTask).toBe(1);
    await Promise.resolve();
    expect(h.state().vpAnyTask).toBe(0);
    void win.innerHeight;
    await flush();
    expect(h.state().vpAnyTask).toBe(0);
    // Write 2 after the frame followed it (900 -> 1,400px): 500 -> 1,000px is the affine V - 400 echo.
    hero.style = "height: 1000px;";
    expect(h.heightStep(styleRec(hero, "height: 500px;"), 1400, 500)).toBe(2);
    // A read inside a user or an image load task arms nothing: an idle write in it is data-driven.
    for (const task of [h.user, h.asset]) {
      const box = node(null);
      task(true);
      void win.innerHeight;
      expect(h.state().vpAnyTask).toBe(0);
      h.onMutations([write(box, "height: 600px;")]);
      task(false);
      expect(h.notAffine(box)).toBe(true);
      await flush();
    }
    // B12 / B19: a timer masonry or spacer writes on its own clock; the resize / rAF / poll reader read innerHeight in an
    // earlier task. Step 1 drops the affine shape for good, so every later step stays page growth whether the steps are
    // equal (600 x 5, V - 300) or grow (600 ... 1,000 and 600 ... 800 by 50), and a fresh element would still match.
    for (const steps of [[600, 600, 600, 600, 600], [600, 700, 800, 900, 1000], [600, 650, 700, 750, 800]]) {
      const grid = node(null);
      void win.innerHeight; // a rAF / poll read
      await flush();
      layouts = env.layouts;
      h.onMutations([write(grid, `height: ${steps[0]}px;`)]);
      expect([steps[1], h.notAffine(grid), h.notHero(grid), env.layouts]).toEqual([steps[1], true, false, layouts]);
      // Page = 600px header + #grid + 300px footer: write k lands on a frame of 900 + y(k - 1) px that grew by step k - 1.
      let y = steps[0];
      for (let k = 1; k < steps.length; k++) {
        const from = y, V = 900 + from, dV = steps[k - 1];
        y += steps[k];
        grid.style = `height: ${y}px;`;
        expect([steps[1], y, h.heightStep(styleRec(grid, `height: ${from}px;`), V, dV)]).toEqual([steps[1], y, 1]);
        expect([steps[1], y, h.heightStep(styleRec(node(`height: ${y}px;`), `height: ${from}px;`), V, dV)]).toEqual([steps[1], y, 2]);
      }
    }
    // The affine shape is lost only for writes in a task with no viewport read, 2s after the last frame expansion, with a
    // measurement and outside a `resize` task (a synchronous resize hero on a --build-static srcdoc that started hidden).
    const sync = node("height: 0px;");
    h.resize(1);
    h.onMutations([write(sync, "height: 500px;")]);
    h.resize(0);
    expect(h.notAffine(sync)).toBe(false);
    sync.style = "height: 1000px;";
    expect(h.heightStep(styleRec(sync, "height: 500px;"), 1400, 500)).toBe(2);
    doc.last = null;
    const early = node(null);
    h.onMutations([write(early, "height: 600px;")]);
    expect(h.notAffine(early)).toBe(false);
    doc.last = { raw: env.raw, flow: env.raw };
    const panel = node("height: 0px;");
    grow(4000, 3400);
    env.now += 400;
    h.onMutations([write(panel, "height: 900px;")]);
    expect(h.notAffine(panel)).toBe(false);
    env.now += 1599;
    h.onMutations([write(panel, "height: 1500px;")]);
    expect(h.notAffine(panel)).toBe(false);
    env.now += 1;
    h.onMutations([write(panel, "height: 2100px;")]);
    expect([h.notAffine(panel), h.notHero(panel)]).toEqual([true, false]);
    // A write that does not grow the element (shrink, opacity) never marks it.
    const card = node("height: 600px;");
    h.onMutations([write(card, "height: 300px;")]);
    h.onMutations([write(card, "height: 300px; opacity: 0.5;")]);
    expect(h.notAffine(card)).toBe(false);
    // Every element of an idle batch is marked; none of a batch written after a read in the same task.
    const big = node(null), batchHero = node(null);
    h.onMutations([write(big, "height: 2000px;"), write(batchHero, "height: 500px;")]);
    expect([h.notAffine(big), h.notAffine(batchHero)]).toEqual([true, true]);
    const big2 = node(null), batchHero2 = node(null);
    void win.innerHeight;
    h.onMutations([write(big2, "height: 2000px;"), write(batchHero2, "height: 500px;")]);
    expect([h.notAffine(big2), h.notAffine(batchHero2)]).toEqual([false, false]);
    await flush();
    // A proportional 0.8x / 1.0x hero keeps returning 2 even when marked (the mark only concerns the affine shape).
    for (const [first, next, V, dV] of [[720, 3376, 4220, 3320], [900, 4220, 4220, 3320]]) {
      const shown = node(null);
      h.onMutations([write(shown, `height: ${first}px;`)]);
      shown.style = `height: ${next}px;`;
      expect([first, h.notAffine(shown), h.heightStep(styleRec(shown, `height: ${first}px;`), V, dV)]).toEqual([first, true, 2]);
    }
    // configureDoc / measureDoc(reset) start fresh: the marks, the recorded lines and the task flag are dropped.
    void win.innerHeight;
    expect(h.state().vpAnyTask).toBe(1);
    h.resetEcho();
    expect([h.notAffine(panel), h.notAffine(big), h.state().vpAnyTask]).toEqual([false, false, 0]);
    await flush();
  });

  test("B12 / B19: a callback reader's echo-like write records its affine line; a later write off that line is page growth", () => {
    const { h, styleRec } = echoHarness();
    const node = (style: string | null) => { const t: any = { nodeName: "DIV", style }; t.getAttribute = () => t.style; return t; };
    // step(t, from, to, V, dV, rec): t grows from -> to on a frame of V px that last grew by dV px.
    const step = (t: any, from: number | null, to: number, V: number, dV: number, rec?: number) => {
      t.style = `height: ${to}px;`;
      return h.heightStep(styleRec(t, from === null ? null : `height: ${from}px;`), V, dV, rec);
    };
    // spacer_page("callback", 600, 200): the spacer reads innerHeight in its own timer, so it stays affine. Step 2 (600 ->
    // 1,200px at V 1,400 / dV 500) looks like a V - 200 hero: an echo, recorded through vpEchoMatch as r = 1.2, C = 480.
    const spacer = node("height: 1200px;");
    expect(h.vpEchoMatch([styleRec(spacer, "height: 600px;")], 1400, 500, 600)).toBe(true);
    const line = h.aff(spacer);
    expect([line.v, line.dv]).toEqual([1400, 500]);
    expect(line.r).toBeCloseTo(1.2, 9);
    expect(line.c).toBeCloseTo(480, 6);
    // Step 3 (1,200 -> 1,800px at V 2,000 / dV 600): the line predicts 1,920px, 120px off: page growth.
    expect(step(spacer, 1200, 1800, 2000, 600, 1)).toBe(1);
    expect(h.aff(spacer)).toBe(line);
    // B19 callback masonry 600 ... 800 by 50 (page = 900 + y): step 2 is recorded, step 3 is 4.17px off (> 2 + 650 / 600).
    // 600 ... 1,000 by 100: 16.7px off (> 2 + 700 / 600). A fresh element at step 3 still matches the affine shape.
    for (const [o, n, V, dV, n3, V3, dV3] of [[600, 1250, 1500, 600, 1950, 2150, 650], [600, 1300, 1500, 600, 2100, 2200, 700]]) {
      const grid = node(null);
      expect(step(grid, o, n, V, dV, 1)).toBe(2);
      expect(h.aff(grid)).toMatchObject({ v: V, dv: dV });
      expect([n3, step(grid, n, n3, V3, dV3, 1)]).toEqual([n3, 1]);
      expect([n3, step(node(null), n, n3, V3, dV3, 1)]).toEqual([n3, 2]);
    }
    // A true affine hero round(0.77 x V) - 200 stays on its line within its integer rounding: 900 -> 493, 1,025 -> 589,
    // 1,400 -> 878, 1,900 -> 1,263, 2,500 -> 1,725px. At V 2,500 it is 3.2px off the step-2 line (> 2px), inside
    // 2 + (2,500 - 1,025) / 125: still an echo, and the step-2 line is kept.
    const round = node(null);
    expect(step(round, 493, 589, 1025, 125, 1)).toBe(2);
    const first = h.aff(round);
    expect(first).toMatchObject({ v: 1025, dv: 125 });
    for (const [o, n, V, dV] of [[589, 878, 1400, 375], [878, 1263, 1900, 500], [1263, 1725, 2500, 600]]) {
      expect([n, step(round, o, n, V, dV, 1)]).toEqual([n, 2]);
      expect(h.aff(round)).toBe(first);
    }
    expect(Math.abs(first.r * 2500 - first.c - 1725)).toBeGreaterThan(2);
    // The first recorded line is kept (cumulative drift is never re-anchored): V - 400 at step 2, 2px off at step 3 (kept),
    // 6px off at step 4 (> 2 + 1,000 / 500): page growth. Re-anchored on step 3 it would be 2px off (an echo).
    const drift = node(null);
    expect(step(drift, 600, 1100, 1500, 500, 1)).toBe(2);
    const anchor = h.aff(drift);
    expect(step(drift, 1100, 1602, 2000, 500, 1)).toBe(2);
    expect(h.aff(drift)).toBe(anchor);
    expect(step(drift, 1602, 2106, 2500, 500, 1)).toBe(1);
    // Only an echo check records (rec): onMutations' own heightStep() call never does.
    const plain = node(null);
    expect(step(plain, 500, 1000, 1400, 500)).toBe(2);
    expect(h.aff(plain)).toBe(undefined);
    expect(step(plain, 500, 1000, 1400, 500, 1)).toBe(2);
    expect(h.aff(plain)).toMatchObject({ r: 1, c: 400, v: 1400, dv: 500 });
    // A hidden-start first write (o = 0, dV >= V / 2) and a proportional 0.8x hero record no line.
    const hidden = node(null);
    expect(step(hidden, null, 1000, 1400, 900, 1)).toBe(2);
    expect(h.aff(hidden)).toBe(undefined);
    const prop = node(null);
    expect(step(prop, 720, 1200, 1500, 600, 1)).toBe(2);
    expect(h.aff(prop)).toBe(undefined);
    h.resetEcho();
    expect([h.aff(spacer), h.aff(round), h.aff(plain)]).toEqual([undefined, undefined, undefined]);
  });

  test("B15 / B17: only a sheet that grew is read again; a pure append is read as its head + new tail; only skipped rules cap a sheet", async () => {
    const { env, h, win, grow, flush, attrRec, sheetOf } = echoHarness();
    const rules = (n: number) => Array.from({ length: n }, (_, i) => `.z${i} { color: red; }`);
    const cls = [attrRec("class")];
    const box = ".box.s3 { display: block; height: 1800px; }", hero = ".hero.t1 { height: 5501px; }";
    const snapshot = async (sheets: string[][]) => {
      await flush();
      h.resetEcho();
      env.sheets = sheets;
      grow(6876, 4220);
      env.now += 20;
      void win.innerHeight;
      return h.state();
    };
    let snap = await snapshot([rules(1)]);
    const match = (V: number, dV: number, dRaw: number) => h.vpEchoMatch(cls, V, dV, dRaw, snap.vpSheets, snap.vpTexts, snap.vpSheetLen);
    const reads = () => { const seen: string[] = []; const capped = h.eachRule((t: string) => seen.push(t), snap.vpSheetLen); return { seen, capped }; };
    // A 4,097-rule sheet is read whole (rules 0..4,096, none skipped): not capped. Lengths record the count and the texts at
    // min(n, 4,096) - 1, n - 2 and n - 1.
    snap = await snapshot([rules(4097), [".a { color: red; }"]]);
    expect([snap.vpTexts.size, snap.vpSheetLen.get(sheetOf(env.sheets[0])), snap.vpSheetLen.get(sheetOf(env.sheets[1]))]).toEqual([
      4098, { n: 4097, m: ".z4095 { color: red; }", u: ".z4095 { color: red; }", t: ".z4096 { color: red; }" }, { n: 1, m: ".a { color: red; }", u: undefined, t: ".a { color: red; }" }]);
    expect(h.eachRule(() => {})).toBeFalsy();
    // CSS-in-JS: the small sheet grows by a fixed-height rule (CSSJS_PAGE): page growth, even read in full (no prevLen).
    env.sheets[1].push(box);
    expect(match(2700, 600, 600)).toBe(false);
    expect(h.vpEchoMatch(cls, 2700, 600, 600, snap.vpSheets, snap.vpTexts)).toBe(false);
    // Unchanged sheets are not read again: only the 2 rules of the grown sheet.
    expect(reads()).toEqual({ seen: [".a { color: red; }", box], capped: undefined });
    // B17: the 4,097-rule sheet itself grows to 4,098 by a pure append: rules 0..4,096 are unchanged, so it is read whole
    // (the head and the new rule), not capped: a fixed-height rule stays page growth.
    snap = await snapshot([rules(4097)]);
    env.sheets[0].push(box);
    expect(reads().seen).toHaveLength(4097);
    expect(reads().capped).toBe(undefined);
    expect([match(2700, 600, 600), match(2700, 600, 480), match(6876, 2656, 2125)]).toEqual([false, false, false]);
    // A rule inserted into the slot past 4,096 (splice at 4,096 of 4,097, 4,097 of 4,098, 4,098 of 4,100) is skipped: capped,
    // an echo only when dRaw / dV is in the band.
    for (const [n, at] of [[4097, 4096], [4098, 4097], [4100, 4098]]) {
      snap = await snapshot([rules(n)]);
      env.sheets[0].splice(at, 0, ".x { color: blue; }");
      expect([n, reads().capped]).toEqual([n, n]);
      expect([n, match(6876, 2656, 2125), match(6876, 2656, 60)]).toEqual([n, true, false]);
    }
    // B17: a 5,000-rule CSS-in-JS sheet appending fixed-height rules: rules 4,095, 4,998 and 4,999 are unchanged, so rules 0..4,095
    // and the new tail are read (not capped): page growth at dRaw / dV 1.0 and 0.8; an appended hero rule is still found.
    snap = await snapshot([rules(5000)]);
    expect(snap.vpSheetLen.get(sheetOf(env.sheets[0]))).toEqual({ n: 5000, m: ".z4095 { color: red; }", u: ".z4998 { color: red; }", t: ".z4999 { color: red; }" });
    env.sheets[0].push(box);
    let r = reads();
    expect([r.seen.length, r.seen[4095], r.seen[4096], r.capped]).toEqual([4097, ".z4095 { color: red; }", box, undefined]);
    expect([match(2700, 600, 600), match(2700, 600, 480)]).toEqual([false, false]);
    env.sheets[0].push(hero);
    expect(match(6876, 2656, 2125)).toBe(true);
    // 4,096 -> 4,097 -> 4,098 rules by pure appends of fixed-height rules: page growth at every step.
    snap = await snapshot([rules(4096)]);
    env.sheets[0].push(box);
    expect([match(2700, 600, 600), reads().capped]).toEqual([false, undefined]);
    env.sheets[0].push(".box.s4 { display: block; height: 2400px; }");
    expect([match(3300, 600, 600), reads().capped, reads().seen.length]).toEqual([false, undefined, 4098]);
    // ... and a 2-rule append whose first rule (index 4,096) is a hero is read: an echo.
    snap = await snapshot([rules(4096)]);
    env.sheets[0].push(hero, ".dummy { color: red; }");
    expect([match(6876, 2656, 2125), reads().capped]).toEqual([true, undefined]);
    // A prefix shift (rule 0 deleted, a rule inserted at 4,097, one appended): rule 4,999 is unchanged but rule 4,095 moved,
    // so it is not a pure append: capped.
    snap = await snapshot([rules(5000)]);
    env.sheets[0].splice(0, 1);
    env.sheets[0].splice(4097, 0, ".x { color: blue; }");
    env.sheets[0].push(".dummy { color: red; }");
    expect([env.sheets[0][4999], reads().capped]).toEqual([".z4999 { color: red; }", 5000]);
    expect([match(6876, 2656, 2125), match(6876, 2656, 60)]).toEqual([true, false]);
    // N32: when the last two rules are identical, an insertion that shifts the tail looks like an append, so the tail text
    // is recorded as 0 (ambiguous) and the sheet is capped (rules 0..4,095 and the last are still read).
    // 5,000 identical rules with a hero inserted at index 100: the head that is read again holds it: an echo.
    const same = () => Array.from({ length: 5000 }, () => ".z { color: red; }");
    snap = await snapshot([same()]);
    expect(snap.vpSheetLen.get(sheetOf(env.sheets[0]))).toEqual({ n: 5000, m: ".z { color: red; }", u: ".z { color: red; }", t: 0 });
    env.sheets[0].splice(100, 0, hero);
    expect([match(6876, 2656, 2125), reads().capped]).toEqual([true, 5000]);
    // dup_all / dup_tail (rule 4,999 a copy of rule 4,998): a hero inserted at index 4,500 is skipped, so the capped sheet
    // is an echo only in the band; rules 0..4,095 and the last rule are read.
    const dupTail = rules(5000);
    dupTail[4999] = dupTail[4998];
    for (const [name, sheet] of [["dup_all", same()], ["dup_tail", dupTail]] as [string, string[]][]) {
      snap = await snapshot([sheet.slice()]);
      expect([name, snap.vpSheetLen.get(sheetOf(env.sheets[0])).t]).toEqual([name, 0]);
      env.sheets[0].splice(4500, 0, hero);
      r = reads();
      expect([name, r.capped, r.seen.length, r.seen[4095], r.seen[4096]]).toEqual([name, 5000, 4097, sheet[4095], sheet[4999]]);
      expect([name, match(6876, 2656, 2125), match(6876, 2656, 60)]).toEqual([name, true, false]);
    }
    // A pure append to dup_tail is ambiguous too: capped, not read as head + tail.
    snap = await snapshot([dupTail.slice()]);
    env.sheets[0].push(box);
    expect([reads().capped, reads().seen.length]).toEqual([5000, 4097]);
    // An alternating tail (..., .z4996, A, B, A): a 2-rule insertion at 4,500 shifts A from 4,997 onto 4,999 (the tail text
    // matches) but .z4996 onto 4,998, not B: capped, an echo in the band. A pure append keeps both texts: head + tail.
    const alt = rules(5000);
    alt[4997] = alt[4999] = ".ta { color: red; }";
    alt[4998] = ".tb { color: red; }";
    snap = await snapshot([alt.slice()]);
    expect(snap.vpSheetLen.get(sheetOf(env.sheets[0]))).toMatchObject({ u: ".tb { color: red; }", t: ".ta { color: red; }" });
    env.sheets[0].splice(4500, 0, hero, ".dummy { color: red; }");
    expect([reads().capped, match(6876, 2656, 2125), match(6876, 2656, 60)]).toEqual([5001, true, false]);
    snap = await snapshot([alt.slice()]);
    env.sheets[0].push(box);
    r = reads();
    expect([r.capped, r.seen.length, r.seen[4096], match(2700, 600, 600)]).toEqual([undefined, 4097, box, false]);
    // A sheet under 4,096 rules growing past 4,097 by a pure append (4,000 -> 4,200) is read whole, not capped.
    snap = await snapshot([rules(4000)]);
    env.sheets[0].push(...rules(4200).slice(4000));
    expect([reads().capped, reads().seen.length, match(2700, 600, 600)]).toEqual([undefined, 4200, false]);
    // A pure append of more than 4,096 rules at once (5,000 -> 9,097) is capped: an echo only in the band.
    snap = await snapshot([rules(5000)]);
    env.sheets[0].push(...rules(9097).slice(5000));
    expect([reads().capped, match(6876, 2656, 2125), match(6876, 2656, 60)]).toEqual([9096, true, false]);
    snap = await snapshot([rules(5000)]);
    env.sheets[0].push(...rules(9096).slice(5000));
    expect([reads().capped, reads().seen.length, match(2700, 600, 600)]).toEqual([undefined, 8192, false]);
    // An unchanged 5,000-rule static sheet (capped when first read) next to the growing CSS-in-JS sheet is not read again:
    // a fixed-height rule stays page growth at any dRaw / dV, and a viewport-proportional rule in the small sheet is found.
    snap = await snapshot([rules(5000), [".a { color: red; }"]]);
    expect([snap.vpTexts.size, snap.vpSheetLen.get(sheetOf(env.sheets[0])).n, snap.vpSheetLen.get(sheetOf(env.sheets[1])).n]).toEqual([4098, 5000, 1]);
    expect(h.eachRule(() => {})).toBeTruthy();
    env.sheets[1].push(box);
    const scans = env.scans;
    expect(reads().seen).toEqual([".a { color: red; }", box]);
    expect(match(2700, 600, 600)).toBe(false);
    expect(match(6876, 2656, 2125)).toBe(false);
    expect(env.scans).toBe(scans + 3);
    env.sheets[1].push(hero);
    expect(match(6876, 2656, 2125)).toBe(true);
    // A <style> whose text is replaced gets a new sheet object: it has no recorded length and is read in full.
    env.sheets = [env.sheets[0], [".a { color: red; }", ".hero.t2 { height: 5501px; }"]];
    expect(match(6876, 2656, 2125)).toBe(true);
    // resetEcho drops the recorded lengths with the rule texts.
    h.resetEcho();
    expect([h.state().vpTexts, h.state().vpSheetLen]).toEqual([null, null]);
    await flush();
  });

  test("B11: a vpRead absorption is given back only with vpSame (the absorbed element kept growing); unrelated growth keeps it", () => {
    const limits = LIVE;
    const spent = { height: 3600, raw: 3600, inner: 3600, baseInner: 900, k: 0, steps: 3, flow: 3600, grewAt: 1000, echo: 0 };
    const absorbed = docSizeDecision(spent, { raw: 4200, inner: 3600, flow: 4200, dirty: true, vpRead: true, now: 1500 }, limits);
    expect(absorbed).toMatchObject({ report: false, rebase: false });
    expect(absorbed.state).toMatchObject({ height: 3600, steps: 3, echo: 600, absAt: 0, pend: false, vpAbsAt: 1500, vpPre: 0 });
    // H === C spacer: the next +600px step of the same element arrives 350ms later with no viewport read -> given back.
    const given = docSizeDecision(absorbed.state, { raw: 4800, inner: 3600, flow: 4800, dirty: true, vpRead: false, vpSame: true, now: 1850 }, limits);
    expect(given).toMatchObject({ report: true, rebase: false });
    expect(given.state).toMatchObject({ height: 4800, echo: 0, vpAbsAt: 0 });
    // The same +600px from anything else (an image, a feed item) is followed by +600px only.
    const other = docSizeDecision(absorbed.state, { raw: 4800, inner: 3600, flow: 4800, dirty: true, vpRead: false, vpSame: false, now: 1850 }, limits);
    expect(other).toMatchObject({ report: true, rebase: false });
    expect(other.state).toMatchObject({ height: 4200, echo: 600, vpAbsAt: 1500 });
    // Another confirmed step meanwhile keeps the first snapshot, so a later give-back still returns everything.
    const again = docSizeDecision(absorbed.state, { raw: 4800, inner: 3600, flow: 4800, dirty: true, vpRead: true, now: 1850 }, limits);
    expect(again.state).toMatchObject({ height: 3600, echo: 1200, vpAbsAt: 1500, vpPre: 0 });
    const back = docSizeDecision(again.state, { raw: 5400, inner: 3600, flow: 5400, dirty: true, vpRead: false, vpSame: true, now: 2200 }, limits);
    expect(back.state).toMatchObject({ height: 5400, echo: 0, vpAbsAt: 0 });
    // A settled 0.8x hero whose 4th write (+1,360px) was absorbed, then one unrelated 600px block 1.0s or 1.4s later:
    // the block is followed, the hero's step stays absorbed. vpSame after 1.5s gives nothing back either.
    const hero = docSizeDecision({ ...spent, height: 10701, raw: 10701, inner: 10701, flow: 10701 },
      { raw: 12061, inner: 10701, flow: 12061, dirty: true, vpRead: true, now: 1500 }, limits);
    expect(hero.state).toMatchObject({ height: 10701, echo: 1360, vpAbsAt: 1500 });
    for (const now of [2500, 2900]) {
      const block = docSizeDecision(hero.state, { raw: 12661, inner: 10701, flow: 12661, dirty: true, vpRead: false, vpSame: false, now }, limits);
      expect([now, block.report, block.state.height, block.state.echo]).toEqual([now, true, 11301, 1360]);
    }
    const expired = docSizeDecision(hero.state, { raw: 12661, inner: 10701, flow: 12661, dirty: true, vpRead: false, vpSame: true, now: 3100 }, limits);
    expect([expired.state.height, expired.state.echo, expired.state.vpAbsAt]).toEqual([11301, 1360, 0]);
    // A settled hero (B3 / B5 / N15) never grows again: no report, no rebase, vpAbsAt expires after 1.5s.
    let prev: any = absorbed.state;
    for (let now = 1600; now <= 3600; now += 100) {
      const tick = docSizeDecision(prev, { raw: 4200, inner: 3600, flow: 4200, dirty: false, vpRead: false, now }, limits);
      expect(tick).toMatchObject({ report: false, rebase: false });
      prev = tick.state;
    }
    expect(prev).toMatchObject({ height: 3600, echo: 600, vpAbsAt: 0 });
    // Growth after the 1.5s window keeps the confirmed echo subtracted.
    const late = docSizeDecision(prev, { raw: 5700, inner: 3600, flow: 5700, dirty: true, vpRead: false, vpSame: true, now: 9000 }, limits);
    expect(late).toMatchObject({ report: true });
    expect(late.state).toMatchObject({ height: 5100, echo: 600, vpAbsAt: 0 });
    const { bridge } = echoHarness();
    expect(bridge).toContain("if (vpRead && !state.vpAbsAt) { state.vpPre = state.echo; state.vpAbsAt = next.now; }");
    expect(bridge).toContain("if (!vpRead && next.vpSame && state.vpAbsAt > 0 && next.now - state.vpAbsAt < 1500 && grown) {");
    expect(bridge).toContain("if (r.target === vpEchoEl && last && now - last.vpAbsAt < 1500 && innerGrewAt <= last.vpAbsAt) { vpSameAt = now; vpNotHero.add(r.target); }");
  });

  test("a JS slide that ends on a frame expansion is given back by one settle reading; confirmed echoes stay absorbed", () => {
    // The 600ms slideDown (3,900 -> 5,400px): steps 1-3 follow it, the last 81px land on a frame expansion (absorbed).
    const readings: [number, number, number][] = [[1000, 3900, 4022], [1130, 4022, 4432], [1260, 4432, 4944], [1390, 4944, 5319], [1520, 5319, 5400]];
    for (const [slide, vpRead] of [[true, false], [false, false], [true, true]]) {
      let prev: any = { ...start(3900), inner: 3900, baseInner: 900 };
      let last: any = null;
      for (const [now, inner, raw] of readings) {
        last = docSizeDecision(prev, { raw, inner, flow: raw, dirty: true, vpRead: vpRead && now === 1520, now }, LIVE);
        prev = last.state;
      }
      expect(last.report).toBe(false);
      expect(prev).toMatchObject({ height: 5319, steps: 3, echo: 81 });
      // measureDoc: absorbed in this reading, 0-500ms after a slide step -> pend (one settle reading).
      const slideAt = slide ? 1505 : 900;
      if (prev.absAt === 1520 && 1520 - slideAt < 500) prev = { ...prev, pend: true };
      const settle = docSizeDecision(prev, { raw: 5400, inner: 5319, flow: 5400, dirty: false, vpRead: false, now: 1520 + 320 + 120 }, LIVE);
      expect([slide, vpRead, settle.report, settle.state.height]).toEqual(slide && !vpRead ? [true, false, true, 5400] : [slide, vpRead, false, 5319]);
    }
    const { bridge } = echoHarness();
    expect(bridge).toContain("if (doc.last.absAt === now && now - slideAt < 500) doc.last.pend = true;\n  if (doc.last.pend && !prevPend && !decision.report) setTimeout(");
  });

  test("the bridge wires the echo check: attributeOldValue, one shared mutation handler, no naive rebase", () => {
    const { bridge } = echoHarness();
    expect(bridge).toContain("doc.observer = new MutationObserver(onMutations);");
    expect(bridge).toContain("{ subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true }");
    expect(bridge).toContain('window.addEventListener("resize", function () { userTask = assetTask = false; rsTask = 1; setTimeout(function () { rsTask = 0; }); syncInner(); scheduleMeasure("resize"); }, true);');
    expect(bridge).toContain('document.addEventListener("load", function (e) { if (e.target.nodeName === "IMG") { assetTask = true; setTimeout(function () { assetTask = false; }); } }, true);');
    expect(bridge).toContain("window.addEventListener(name, function () { userTask = true; setTimeout(function () { userTask = false; }); }, true);");
    expect(bridge).not.toContain("userAt");
    expect(bridge).toContain("if (!root || this === document.documentElement) try { viewportRead(v); } catch (e) {} return v;");
    expect(bridge).toContain('var nativeClientHeight = spy(Element.prototype, "clientHeight", true);');
    expect(bridge).toContain("if (vpRead) state.absAt = state.selfAt = 0;");
    expect(bridge).not.toContain("resizeVpAt");
  });

  test("a page that shrinks below the frame asks the Studio to re-measure from the preset height", () => {
    const prev = { ...start(4400), inner: 4400, raw: 4400, flow: 4400 };
    const shrink = docSizeDecision(prev, { raw: 4400, inner: 4400, flow: 2200, dirty: true, now: 9000 }, LIMITS);
    expect(shrink).toMatchObject({ report: false, rebase: true });
    const steady = docSizeDecision(prev, { raw: 4400, inner: 4400, flow: 4400, dirty: false, now: 9000 }, LIMITS);
    expect(steady).toMatchObject({ report: false, rebase: false });
  });

  test("the Studio accepts only current, Full-mode, same-width doc-size reports, clamped to [preset, 16,384]", () => {
    const screen = { heightMode: "full", presetWidth: 1440, presetHeight: 900 };
    expect(validDocSize({ width: 1440, height: 4405.4, seq: 3 }, screen, 3, 16384)).toBe(4405);
    expect(validDocSize({ width: 1440, height: 4405, seq: 2 }, screen, 3, 16384)).toBeNull();
    expect(validDocSize({ width: 820, height: 4405, seq: 3 }, screen, 3, 16384)).toBeNull();
    expect(validDocSize({ width: 1440, height: 4405, seq: 3 }, { ...screen, heightMode: "fixed" }, 3, 16384)).toBeNull();
    expect(validDocSize({ width: 1440, height: 300, seq: 3 }, screen, 3, 16384)).toBe(900);
    expect(validDocSize({ width: 1440, height: 99999, seq: 3 }, screen, 3, 16384)).toBe(16384);
    expect(validDocSize({ width: 1440, height: "x", seq: 3 }, screen, 3, 16384)).toBeNull();
    expect(validDocSize(null, screen, 3, 16384)).toBeNull();
  });

  test("Smart Fit Width top-aligns tall pages (height / width > 1.8) and contains the rest", () => {
    const tall = fitPlacement(1440, 5990, 920, 803);
    expect(tall.zoom).toBeCloseTo((920 - 96) / 1440, 6);
    expect(tall.panY).toBe(48);
    expect(tall.panX).toBe(48);
    const desktop = fitPlacement(1440, 900, 920, 803);
    expect(desktop.zoom).toBeCloseTo((920 - 96) / 1440, 6);
    expect(desktop.panY).toBe(Math.round((803 - 900 * desktop.zoom) / 2));
    const shortTall = fitPlacement(300, 600, 1000, 1000);
    expect(shortTall.zoom).toBe(1);
    expect(shortTall.panY).toBe(200);
    expect(fitPlacement(1440, 16384, 300, 300).zoom).toBeGreaterThanOrEqual(0.05);
  });
});

describe("v0.2.1 static assets", () => {
  const html = readFileSync(join(import.meta.dir, "../public/index.html"), "utf8");
  const css = readFileSync(join(import.meta.dir, "../public/style.css"), "utf8").replace(/\r\n/g, "\n");
  const app = readFileSync(join(import.meta.dir, "../public/app.js"), "utf8");
  const bridge = readFileSync(join(import.meta.dir, "../public/preview-bridge.js"), "utf8");

  test("ship the height toggle, collapse buttons and stage pills", () => {
    for (const id of ["liveHeightMode", "collapseLeftBtn", "collapseRightBtn", "expandLeftBtn", "expandRightBtn", "stageRightPills", "stageScreenCount", "stageAnnCount", "stageQuickExport"]) {
      expect(html).toContain(`id="${id}"`);
      expect(app).toContain(`${id}: $("${id}")`);
    }
    expect(html).toContain('data-height-mode="full"');
    expect(html).toContain('data-height-mode="fixed"');
    for (const key of ["fullHeight", "fixedHeight", "collapseLeftTitle", "collapseRightTitle", "expandLeftTitle", "expandRightTitle", "quickExport", "quickExportTitle"]) {
      expect(app.match(new RegExp(`\\b${key}:`, "g"))?.length).toBe(2);
    }
  });

  test("collapse only on desktop, persist under ui-fixer:panels and keep drawers below 1025px", () => {
    expect(app).toContain('var PANELS_KEY = "ui-fixer:panels";');
    expect(app).toContain("var MAX_DOC_HEIGHT = 16384;");
    expect(app).toContain("window.innerWidth >= 1025");
    expect(css).toContain("@media (min-width: 1025px) {\n  body.left-collapsed .app");
    expect(css).toContain("@media (max-width: 1024px) {\n  .icon-btn.pane-collapse,\n  .stage-panel-pill,\n  .stage-panel-pill-group {\n    display: none !important;");
    expect(css).toContain("container-name: stage;");
  });

  test("the bridge relays [ / ] / \\ only outside editable fields and IME composition, with one wildcard postMessage", () => {
    expect(bridge).toContain("event.isComposing");
    expect(bridge).toContain("event.keyCode === 229");
    expect(bridge).toContain("isContentEditable");
    expect(bridge).toContain('if (raw === "[" || raw === "]" || raw === "\\\\" || raw === "\u00a5") {');
    expect(bridge).toContain('case "measureDoc":');
    expect(bridge).toContain("MAX_DOC_HEIGHT = 16384");
    expect(bridge.split('postMessage(message, "*")').length - 1).toBe(1);
  });
});

describe("v0.2.1 export of measured live screen sizes", () => {
  test("sanitizeScreenSizes keeps valid live sizes and ignores images and unknown ids", () => {
    const screens = [
      { id: "dir:page.html", kind: "html" },
      { id: "url:/", kind: "url" },
      { id: "dir:shot.png", kind: "image" },
    ];
    expect(sanitizeScreenSizes(undefined, screens)).toEqual({});
    expect(sanitizeScreenSizes(null, screens)).toEqual({});
    expect(
      sanitizeScreenSizes(
        { "dir:page.html": { width: 1440, height: 5990 }, "url:/": { width: 390, height: 16384 }, "dir:shot.png": { width: 1, height: "x" }, "dir:nope.html": [] },
        screens,
      ),
    ).toEqual({ "dir:page.html": { width: 1440, height: 5990 }, "url:/": { width: 390, height: 16384 } });
    for (const bad of [[], "1440x900", 7, { "dir:page.html": null }, { "dir:page.html": [1440, 900] }, { "dir:page.html": { width: 0, height: 900 } }, { "dir:page.html": { width: 1440, height: 99999 } }, { "dir:page.html": { width: 1440.5, height: 900 } }, { "dir:page.html": { width: "1440", height: 900 } }, { "dir:page.html": { width: 1440, height: 159 } }, { "dir:page.html": { width: 8193, height: 900 } }]) {
      expect(() => sanitizeScreenSizes(bad, screens)).toThrow(PathError);
    }
  });

  test("/api/export writes the Full-page height to feedback.json, the round archive and feedback.md", async () => {
    const caseRoot = mkdtempSync(join(tmpdir(), "ui-fixer-sizes-"));
    const caseDir = join(caseRoot, "screens");
    const caseOut = join(caseRoot, "out");
    mkdirSync(caseDir);
    writeFileSync(join(caseDir, "page.html"), "<!doctype html><title>Tall</title><div style='height:5990px'></div>");
    writeFileSync(join(caseDir, "shot.png"), makePng(120, 80));
    const exporter = await startServer({ dir: caseDir, out: caseOut, title: "Sizes", port: 0, open: false, lang: "en", langExplicit: false });
    const send = (body: unknown) =>
      fetch(new URL("/api/export", exporter.url), {
        method: "POST",
        headers: { "content-type": "application/json", "x-ui-fixer-token": exporter.token, origin: exporter.studioOrigin, "sec-fetch-site": "same-origin" },
        body: JSON.stringify(body),
      });
    const annotations = [
      { id: "a1", n: 1, screenId: "dir:page.html", kind: "element", rect: [56, 3500, 200, 40], element: { role: "button", label: "Bottom" }, viewport: "1440x900", comment: "bottom" },
      { id: "a2", n: 2, screenId: "dir:shot.png", kind: "rect", rect: [10, 20, 30, 40], comment: "image" },
    ];
    try {
      for (const screenSizes of [
        { "dir:page.html": { width: 1440, height: 99999 } },
        { "dir:page.html": { width: 0, height: 5990 } },
        [{ width: 1440, height: 5990 }],
        { "dir:page.html": { width: 1440, height: 5990.5 } },
        { "dir:page.html": "1440x5990" },
      ]) {
        const res = await send({ annotations, screenSizes });
        expect(res.status).toBe(400);
      }
      expect(existsSync(join(caseOut, "rounds", "round-001"))).toBe(false);

      const res = await send({ annotations, screenSizes: { "dir:page.html": { width: 1440, height: 5990 }, "dir:shot.png": { width: 1440, height: 5990 } } });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.round).toBe(1);
      for (const file of [join(caseOut, "feedback.json"), join(caseOut, "rounds", "round-001", "feedback.json")]) {
        const feedback = JSON.parse(readFileSync(file, "utf8"));
        const byId = (id: string) => feedback.screens.find((screen: { id: string }) => screen.id === id);
        expect(byId("dir:page.html")).toMatchObject({ kind: "html", width: 1440, height: 5990 });
        expect(byId("dir:shot.png")).toMatchObject({ kind: "image", width: 120, height: 80 });
      }
      for (const file of [join(caseOut, "feedback.md"), join(caseOut, "rounds", "round-001", "feedback.md")]) {
        const md = readFileSync(file, "utf8");
        expect(md).toContain("1440 × 5990 px)");
        expect(md).not.toContain("1440 × 900 px)");
        expect(md).toContain("[56, 3500, 200, 40] px / [3.89%, 58.43%, 13.89%, 0.67%]");
        expect(md).toContain("## shot.png (120 × 80 px)");
        const percents = [...md.matchAll(/(-?\d+(?:\.\d+)?)%/g)].map((match) => Number(match[1]));
        expect(percents.length).toBeGreaterThan(0);
        expect(percents.every((value) => value >= 0 && value <= 100)).toBe(true);
      }

      // Without screenSizes the server falls back to the preset size it knows (backwards compatible).
      const legacy = await send({ annotations: annotations.slice(0, 1) });
      expect(legacy.status).toBe(200);
      expect(JSON.parse(readFileSync(join(caseOut, "feedback.json"), "utf8")).screens[0]).toMatchObject({ width: 1440, height: 900 });
    } finally {
      await exporter.stop();
      rmSync(caseRoot, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------- v0.2.2: Space hand grip & canvas annotation toggle

describe("v0.2.2 Space hand grip and canvas annotation toggle", () => {
  const read = (rel: string) => readFileSync(join(import.meta.dir, rel), "utf8").replace(/\r\n/g, "\n");
  const html = read("../public/index.html");
  const css = read("../public/style.css");
  const app = read("../public/app.js");
  const bridge = read("../public/preview-bridge.js");

  test("#toggleOverlayBtn sits in the compact History toolbar with a monochrome SVG and aria-pressed=false", () => {
    const start = html.indexOf('<div class="toolbar compact" aria-label="History"');
    const end = html.indexOf("</div>", start);
    expect(start).toBeGreaterThan(0);
    const toolbar = html.slice(start, end);
    const button = toolbar.indexOf('id="toggleOverlayBtn"');
    expect(button).toBeGreaterThan(toolbar.indexOf('id="redoBtn"'));
    expect(button).toBeLessThan(toolbar.indexOf('id="tabletFit"'));
    const tag = toolbar.slice(toolbar.lastIndexOf("<button", button), toolbar.indexOf("</button>", button));
    for (const attr of ['type="button"', 'class="icon-btn overlay-toggle"', 'aria-pressed="false"', 'data-i18n-title="toggleOverlayHideTitle"', 'data-i18n-aria-label="toggleOverlayHideTitle"', 'title="Hide annotations on canvas (O)"']) {
      expect(tag).toContain(attr);
    }
    expect(tag).toContain('<svg viewBox="0 0 24 24" aria-hidden="true">');
    expect(tag).toContain('stroke="currentColor"');
    for (const source of [html, css, app, bridge]) expect(source).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  test("the Studio keeps the toggle session-only, bilingual and wired to O and the button", () => {
    expect(app).toContain("hideAnnotations: false,");
    expect(app).toContain("peekAnnotationId: null,");
    expect(app).not.toMatch(/localStorage[^\n]*hideAnnotations|hideAnnotations[^\n]*localStorage/);
    expect(app).not.toMatch(/localStorage[^\n]*peekAnnotationId|peekAnnotationId[^\n]*localStorage/);
    expect(app).toContain('toggleOverlayBtn: $("toggleOverlayBtn")');
    expect(app).toContain('toggleOverlayHideTitle: "Hide annotations on canvas (O)", toggleOverlayShowTitle: "Show annotations on canvas (O)"');
    expect(app).toContain('toggleOverlayHideTitle: "キャンバス上の修正指示を隠す (O)", toggleOverlayShowTitle: "キャンバス上の修正指示を表示 (O)"');
    for (const helper of ["setSpacePan", "syncOverlayToggle", "setAnnotationsHidden", "toggleAnnotationsVisible"]) {
      expect(app).toContain(`function ${helper}(`);
    }
    expect(app).toMatch(/var EYE_ICON = '<svg [^']*<\/svg>';/);
    expect(app).toMatch(/var EYE_OFF_ICON = '<svg [^']*<\/svg>';/);
    expect(app).toContain('el.toggleOverlayBtn.addEventListener("click", toggleAnnotationsVisible);');
    expect(app).toContain('case "o":\n      case "O":\n        if (state.popover || openDrawer || e.altKey || e.isComposing || e.keyCode === 229) return;');
  });

  test("Focus-only while hidden: adding or picking a note never reveals all, only the active one is drawn", () => {
    const body = (fn: string) => app.slice(app.indexOf(fn), app.indexOf("\n  }\n", app.indexOf(fn)));
    // The eye button / O is the only way to show every marker again.
    expect(app).not.toContain("setAnnotationsHidden(false)");
    for (const fn of ["function focusAnnotation(", "function addAnnotation("]) {
      expect(body(fn)).not.toContain("setAnnotationsHidden(");
    }
    expect(body("function focusAnnotation(")).toContain("state.peekAnnotationId = state.hideAnnotations ? id : null;");
    expect(body("function addAnnotation(")).toContain("state.peekAnnotationId = null;");
    // renderOverlay keeps the hover highlight and drag preview and, while hidden, draws only the focused marker.
    const render = app.slice(app.indexOf("function renderOverlay()"), app.indexOf("function drawAnnotation("));
    const focus = render.indexOf("var focusId = state.hideAnnotations ? ((state.popover && state.popover.id) || state.peekAnnotationId) : null;");
    const skip = render.indexOf("if (state.hideAnnotations && a.id !== focusId) return;");
    expect(render.indexOf("state.hoverElement && !gesture")).toBeLessThan(focus);
    expect(focus).toBeLessThan(skip);
    expect(skip).toBeLessThan(render.indexOf('gesture.type === "create"'));
    expect(render).not.toContain("if (!state.hideAnnotations) {");
    // Opening a popover draws its marker at once; saving or closing it hides the marker again.
    const open = body("function openPopover(");
    expect(open.indexOf("state.popover = { id: id, isNew: isNew")).toBeLessThan(open.indexOf("if (state.hideAnnotations) renderOverlay();"));
    const save = body("function savePopover(");
    expect(save).toContain("state.popover = null;\n    state.peekAnnotationId = null;");
    expect(save.indexOf("state.peekAnnotationId = null;")).toBeLessThan(save.indexOf("changed();"));
    const close = body("function closePopover(");
    expect(close).toContain("state.popover = null;\n    state.peekAnnotationId = null;");
    expect(close).toContain("if (!p.isNew) {\n      if (state.hideAnnotations) renderOverlay();");
    // Every exit from a peek clears it.
    const hide = body("function setAnnotationsHidden(");
    expect(hide).toContain("closePopover(!(state.popover.isNew && !el.popText.value.trim()));");
    expect(hide.indexOf("state.peekAnnotationId = null;")).toBeLessThan(hide.indexOf("state.hideAnnotations = next;"));
    for (const fn of ["function selectScreen(", "function undo(", "function redo("]) {
      expect(body(fn)).toContain("state.peekAnnotationId = null;");
    }
    expect(body("function removeAnnotation(")).toContain("if (state.peekAnnotationId === id) state.peekAnnotationId = null;");
    expect(app).toContain('if (state.peekAnnotationId !== null) {\n      state.peekAnnotationId = null;\n      renderOverlay();\n    }\n    var p = toImage(e.clientX, e.clientY);\n    gesture = {\n      type: "create",');
    expect(app).toContain('else if (state.selectedId || state.peekAnnotationId) {\n          state.selectedId = null;\n          state.peekAnnotationId = null;\n          renderAll();');
    expect(app).toContain('if (state.liveMode === "interact") state.peekAnnotationId = null;');
    expect(app).toContain('if (data.key === "i") state.peekAnnotationId = null;');
  });

  test("Space grips without changing the tool, glides on pointer moves and re-anchors instead of jumping", () => {
    expect(app).toContain('var shownTool = state.space ? "pan" : state.tool;');
    expect(app).toContain('case " ":\n        // Space never grips while a popover, drawer or IME composition owns the key (typing returned above).\n        if (state.popover || openDrawer || e.altKey || e.isComposing || e.keyCode === 229) return;\n        e.preventDefault();\n        setSpacePan(true);');
    expect(app).toContain('if (!state.space || gesture || e.pointerType === "touch" || !currentScreen()) return;');
    expect(app).toContain('document.documentElement.addEventListener("pointerleave", function () {\n    spacePan = null;');
    expect(app).toContain("if (state.space) spacePan = isFinite(e.clientX) && isFinite(e.clientY) ? { x: e.clientX, y: e.clientY } : null;");
    expect(app).toContain("if (!state.space) updateHover(e);");
    expect(app).toContain('window.addEventListener("blur", function () {\n    setSpacePan(false);');
    // The first move after Space only anchors: setSpacePan never guesses a pointer position.
    const grip = app.slice(app.indexOf("function setSpacePan("), app.indexOf("function syncOverlayToggle("));
    expect(grip).toContain("spacePan = null;");
    expect(grip).not.toContain("clientX");
  });

  test("bridge Space / O relay stays behind the origin + source checks and the single wildcard postMessage", () => {
    expect(bridge).toContain("var bridgeSpace = false;");
    expect(bridge).toContain('if (raw === " ") {\n  // Outside editable fields Space is the Studio hand grip: the preview neither scrolls nor clicks.\n  event.preventDefault();\n  if (!bridgeSpace) { bridgeSpace = true; state.pan = true; post({ type: "space", down: true }); }');
    expect(bridge).toContain('bridgeSpace = false; state.pan = false; post({ type: "space", down: false }); return true;');
    expect(bridge).toContain('document.addEventListener("keyup", function (event) {\n if (event.key === " " && releaseSpace()) event.preventDefault();\n}, true);');
    expect(bridge).toContain('window.addEventListener("blur", releaseSpace);');
    expect(bridge).toContain('if (key === "f" || key === "i" || key === "a" || key === "o") post({ type: "key", key: key });');
    expect(bridge).toContain("state.pan = !!data.pan || bridgeSpace;");
    // Space is only checked after the modifier / IME / editable-field guards.
    expect(bridge.indexOf('if (raw === " ") {')).toBeGreaterThan(bridge.indexOf("if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;"));
    expect(bridge.split('postMessage(message, "*")').length - 1).toBe(1);
    expect(bridge).toContain("window.parent.postMessage(message, studioOrigin);");
    expect(bridge).toContain("if (event.source !== window.parent) return;");
    expect(bridge).toContain("if (allowedOrigins.indexOf(event.origin) < 0) return;");
    // The Studio handles "space" only after its own origin / source / channel checks, and never steals focus from the preview.
    const handler = app.slice(app.indexOf("function handleBridgeMessage("), app.indexOf('window.addEventListener("message", handleBridgeMessage);'));
    expect(handler.indexOf("if (!frame || event.source !== frame) return;")).toBeLessThan(handler.indexOf('case "space":'));
    expect(handler.indexOf("data.channel !== CHANNEL_IN")).toBeLessThan(handler.indexOf('case "space":'));
    expect(handler).toContain('if (!el.modal.hidden || state.popover || openDrawer || isTyping(document.activeElement)) return;\n        setSpacePan(true);');
    expect(handler).toContain('} else if (data.key === "o") {\n          if (openDrawer || isTyping(document.activeElement)) return;\n          toggleAnnotationsVisible();');
    expect(handler).not.toContain("window.focus()");
    expect(html).toContain('<iframe id="liveFrame" class="live-frame" sandbox="allow-scripts" hidden></iframe>');
  });

  test("CSS: grabbing after .live-interact, inert overlay under Space, and a pale-jade pressed toggle", () => {
    const interact = css.indexOf(".viewport.live-interact {\n  cursor: default;\n}");
    const grab = css.indexOf(".viewport.space,\n.viewport.live-interact.space,\n.viewport.panning,\n.viewport.live-interact.panning {\n  cursor: grabbing;\n}");
    expect(interact).toBeGreaterThan(0);
    expect(grab).toBeGreaterThan(interact);
    expect(css).not.toContain(".viewport.panning,\n.viewport.space {\n  cursor: grab;");
    expect(css).toContain(".viewport.space .overlay,\n.viewport.space .overlay * {\n  pointer-events: none;\n}");
    expect(css).toContain('.overlay-toggle[aria-pressed="true"],\n.icon-btn.overlay-toggle[aria-pressed="true"]:hover:not(:disabled) {\n  background: rgba(164, 218, 198, 0.16);\n  border-color: rgba(164, 218, 198, 0.35);\n  color: var(--accent);\n}');
    // No floating badge or banner over the canvas while annotations are hidden.
    expect(css).not.toMatch(/\.overlay-hidden[^{]*\{[^}]*(content|position)\s*:/);
  });
});
