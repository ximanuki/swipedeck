#!/usr/bin/env node
// @ts-check
/**
 * UI Fixer: a local, dependency-free studio for marking up UI, web, slide, PDF and copy feedback.
 *
 *   ui-fixer <images-dir|file.html|loopback-url> [--out <dir>] [--viewport WxH] [--lang en|ja]
 *   ui-fixer --dir <images-dir>|--html <file.html> --build-static <out.html>
 *
 * Runs unchanged on Node >= 22.18.0 and Bun >= 1.1.0 (pure ESM, zero dependencies, no build step).
 *
 * Two loopback origins are used:
 *   - Studio  (http://127.0.0.1:<studioPort>)  the UI, its CSRF token and the /api/* endpoints.
 *   - Preview (http://127.0.0.1:<previewPort>) /__ui-fixer__/local/* prototypes, the --url proxy
 *     (including WebSocket HMR upgrades) and /__ui-fixer-bridge__.js.
 * Pages in the preview frame can never read the Studio DOM or token: the two talk only through
 * origin-pinned postMessage. Every POST needs the per-run X-UI-Fixer-Token header, a matching
 * Origin and (when sent) Sec-Fetch-Site: same-origin. Every file read or written must resolve
 * inside --dir, --html's directory or --out.
 */
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { connect as netConnect, createServer as createNetServer } from "node:net";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// Runtime guard

export const MIN_NODE_VERSION = "22.18.0";

/**
 * @param {string} version e.g. "22.18.0" or "v24.1.0"
 * @param {string} [minimum]
 */
export function isSupportedNode(version, minimum = MIN_NODE_VERSION) {
  const parse = (/** @type {string} */ text) => String(text).replace(/^v/, "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const have = parse(version);
  const need = parse(minimum);
  for (let i = 0; i < 3; i++) {
    if ((have[i] ?? 0) > (need[i] ?? 0)) return true;
    if ((have[i] ?? 0) < (need[i] ?? 0)) return false;
  }
  return true;
}

const MODULE_PATH = fileURLToPath(import.meta.url);

/** True when this file is the process entry point (node, bun, or a node_modules/.bin symlink). */
function isMainModule() {
  const meta = /** @type {{ main?: boolean }} */ (/** @type {unknown} */ (import.meta));
  if (typeof meta.main === "boolean") return meta.main;
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(MODULE_PATH);
  } catch {
    return false;
  }
}

if (!process.versions.bun && !isSupportedNode(process.versions.node)) {
  const message =
    `ui-fixer requires Node.js >= ${MIN_NODE_VERSION} (found ${process.versions.node}). ` +
    "Upgrade Node.js, or run it with Bun >= 1.1.0: bunx ui-fixer";
  if (isMainModule()) {
    console.error(message);
    process.exit(1);
  }
  throw new Error(message);
}

const HERE = import.meta.dirname ?? dirname(MODULE_PATH);
const PUBLIC_DIR = join(HERE, "..", "public");
const require = createRequire(import.meta.url);
/** format.js is a UMD script shared with the browser (public/package.json marks it CommonJS). */
const Format = /** @type {{ buildMarkdown(input: unknown): string }} */ (require("../public/format.js"));
const PACKAGE = /** @type {{ version: string }} */ (require("../package.json"));

export const VERSION = PACKAGE.version;

export const IMAGE_EXTENSIONS = /** @type {const} */ ([".png", ".jpg", ".jpeg", ".webp"]);
/** @type {Record<string, string>} */
const LOCAL_MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** Hard cap on any request body, enforced by the HTTP adapter (HTTP 413). */
export const MAX_REQUEST_BYTES = 256 * 1024 * 1024;
/** @type {Record<string, string>} */
const MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1"];
export const BRIDGE_PATH = "/__ui-fixer-bridge__.js";
export const LOCAL_PREFIX = "/__ui-fixer__/local/";

/**
 * @typedef {object} Options
 * @property {string | null} dir
 * @property {string | null} html
 * @property {string | null} url
 * @property {{ width: number, height: number }} viewport
 * @property {string} out
 * @property {string} title
 * @property {number} port
 * @property {number} [previewPort]
 * @property {boolean | null} open
 * @property {string | null} buildStatic
 * @property {"en" | "ja"} lang
 * @property {boolean} langExplicit
 * @property {boolean} [version]
 * @property {boolean} [help]
 */

export class UsageError extends Error {}

/** @param {string} raw */
export function validateLoopbackUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new UsageError(`invalid --url: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new UsageError("--url must use http or https");
  if (url.username || url.password) throw new UsageError("--url must not include credentials");
  if (!LOOPBACK_HOSTS.includes(bareHostname(url))) {
    throw new UsageError("--url must target localhost, 127.0.0.1, or ::1");
  }
  return url;
}

/** @param {URL} url */
function bareHostname(url) {
  return url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

/** @param {string} raw @param {string} flag */
function parsePort(raw, flag) {
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError(`invalid ${flag}: ${raw}`);
  return port;
}

/**
 * @param {string[]} argv
 * @returns {Options}
 */
export function parseArgs(argv) {
  /** @type {string | null} */ let dir = null;
  /** @type {string | null} */ let html = null;
  /** @type {string | null} */ let url = null;
  let urlProvided = false;
  let viewport = { width: 1440, height: 900 };
  /** @type {string | null} */ let out = null;
  let title = "UI Fixer";
  let port = 0;
  let previewPort = 0;
  /** @type {boolean | null} */ let open = null;
  /** @type {string | null} */ let buildStatic = null;
  /** @type {"en" | "ja"} */ let lang = "en";
  let langExplicit = false;
  let version = false;
  let help = false;
  /** @type {string[]} */
  const positional = [];
  const value = (/** @type {number} */ index, /** @type {string} */ flag) => {
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) throw new UsageError(`${flag} needs a value`);
    return next;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--dir":
        dir = value(i++, arg);
        break;
      case "--html":
        html = value(i++, arg);
        break;
      case "--url":
        url = value(i++, arg);
        urlProvided = true;
        break;
      case "--viewport": {
        const raw = value(i++, arg);
        const match = /^(\d+)x(\d+)$/i.exec(raw);
        const width = match ? Number(match[1]) : 0;
        const height = match ? Number(match[2]) : 0;
        if (!match || !Number.isInteger(width) || !Number.isInteger(height) || width < 240 || width > 4096 || height < 240 || height > 4096) {
          throw new UsageError(`invalid --viewport: ${raw}`);
        }
        viewport = { width, height };
        break;
      }
      case "--out":
        out = value(i++, arg);
        break;
      case "--title":
        title = value(i++, arg);
        break;
      case "--port":
        port = parsePort(value(i++, arg), arg);
        break;
      case "--preview-port":
        previewPort = parsePort(value(i++, arg), arg);
        break;
      case "--open":
        open = true;
        break;
      case "--no-open":
        open = false;
        break;
      case "--build-static":
        buildStatic = value(i++, arg);
        break;
      case "--lang": {
        const raw = value(i++, arg);
        if (raw !== "en" && raw !== "ja") throw new UsageError(`invalid --lang: ${raw}`);
        lang = raw;
        langExplicit = true;
        break;
      }
      case "--version":
      case "-v":
        version = true;
        break;
      case "--help":
      case "-h":
        help = true;
        break;
      default:
        if (arg.startsWith("-")) throw new UsageError(`unknown argument: ${arg}\n${USAGE}`);
        positional.push(arg);
        break;
    }
  }
  if (positional.length > 1) throw new UsageError(`unexpected positional arguments: ${positional.slice(1).join(" ")}\n${USAGE}`);
  if (positional.length) {
    const candidate = positional[0];
    if (/^https?:\/\//i.test(candidate)) {
      if (urlProvided) throw new UsageError(`provide the URL either positionally or with --url, not both\n${USAGE}`);
      url = candidate;
    } else if (/\.(html?|HTML?)$/i.test(candidate) || (existsSync(candidate) && statSync(candidate).isFile())) {
      if (html) throw new UsageError(`provide the HTML file either positionally or with --html, not both\n${USAGE}`);
      html = candidate;
    } else {
      if (dir) throw new UsageError(`provide the images directory either positionally or with --dir, not both\n${USAGE}`);
      dir = candidate;
    }
  }
  if (urlProvided || url !== null) url = validateLoopbackUrl(url ?? "").toString();
  if (!dir && !html && !url && !version && !help) throw new UsageError(`provide --dir, --html, or --url\n${USAGE}`);
  if (buildStatic && url) throw new UsageError("--build-static cannot embed a live --url dev server; use --dir or --html");
  if (port && previewPort && port === previewPort) throw new UsageError("--port and --preview-port must differ");
  const resolvedDir = dir ? resolve(dir) : null;
  const resolvedHtml = html ? resolve(html) : null;
  const resolvedOut = out
    ? resolve(out)
    : resolvedDir
      ? join(resolvedDir, ".ui-fixer-session")
      : resolvedHtml
        ? join(dirname(resolvedHtml), ".ui-fixer-session")
        : join(process.cwd(), ".ui-fixer-session");
  return {
    dir: resolvedDir,
    html: resolvedHtml,
    url,
    viewport,
    out: resolvedOut,
    title,
    port,
    previewPort,
    open,
    buildStatic: buildStatic ? resolve(buildStatic) : null,
    lang,
    langExplicit,
    version,
    help,
  };
}

const USAGE = `usage: ui-fixer <images-dir|file.html|loopback-url> [--out <dir>] [--title <label>] [--port <n>] [--preview-port <n>] [--viewport WxH] [--open|--no-open] [--lang en|ja]
       ui-fixer --dir <images-dir> | --html <file.html> | --url <loopback-url>
       ui-fixer --dir <images-dir>|--html <file.html> --build-static <out.html>
       ui-fixer --version`;

// ---------------------------------------------------------------------------
// Paths

export class PathError extends Error {
  /**
   * @param {string} message
   * @param {400 | 403 | 404} status
   */
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** Thrown by the HTTP adapter when a request body exceeds MAX_REQUEST_BYTES. */
export class RequestTooLargeError extends Error {
  constructor() {
    super("request too large");
    this.status = 413;
  }
}

/**
 * A single file name: no separators, no `..`, no NUL, not absolute, not hidden.
 * @param {string} name
 */
export function assertSafeName(name) {
  if (
    !name ||
    name.length > 255 ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes(":") ||
    name.includes("\0") ||
    name === "." ||
    name === ".." ||
    name.includes("..") ||
    name.startsWith(".") ||
    isAbsolute(name)
  ) {
    throw new PathError(`invalid file name: ${JSON.stringify(name)}`, 400);
  }
  return name;
}

/** @param {unknown} error */
function errnoCode(error) {
  return error && typeof error === "object" && "code" in error ? /** @type {{ code?: string }} */ (error).code : undefined;
}

/**
 * Joins `name` onto `base` and checks that the real path (after symlinks) stays inside `base`.
 * Dangling symlinks are rejected when the path does not exist yet.
 * @param {string} base
 * @param {string} name
 * @param {boolean} mustExist
 */
export function containedPath(base, name, mustExist) {
  assertSafeName(name);
  const realBase = realpathSync(base);
  const candidate = join(realBase, name);
  if (!existsSync(candidate)) {
    if (mustExist) throw new PathError("not found", 404);
    try {
      if (lstatSync(candidate).isSymbolicLink()) throw new PathError("path escapes its directory", 403);
    } catch (error) {
      if (error instanceof PathError) throw error;
      if (errnoCode(error) !== "ENOENT") throw error;
    }
    return candidate;
  }
  // Symlinks are followed, and must land inside the base.
  const real = realpathSync(candidate);
  const rel = relative(realBase, real);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new PathError("path escapes its directory", 403);
  }
  return real;
}

/**
 * @param {string} base
 * @param {string} relPath
 * @param {boolean} mustExist
 */
export function containedSubpath(base, relPath, mustExist) {
  if (!relPath || relPath.startsWith("/") || relPath.includes("\\") || relPath.includes("\0")) {
    throw new PathError("invalid relative path", 400);
  }
  const segments = relPath.split("/");
  if (segments.some((segment) => !segment)) throw new PathError("invalid relative path", 400);
  for (const segment of segments) assertSafeName(segment);
  const realBase = realpathSync(base);
  const candidate = join(realBase, ...segments);
  if (!existsSync(candidate)) {
    if (mustExist) throw new PathError("not found", 404);
    let ancestor = candidate;
    while (!existsSync(ancestor)) {
      try {
        if (lstatSync(ancestor).isSymbolicLink()) throw new PathError("path escapes its directory", 403);
      } catch (error) {
        if (error instanceof PathError) throw error;
        if (errnoCode(error) !== "ENOENT") throw error;
      }
      const parent = dirname(ancestor);
      if (parent === ancestor) break;
      ancestor = parent;
    }
    const realAncestor = realpathSync(ancestor);
    const ancestorRel = relative(realBase, realAncestor);
    if (ancestorRel.startsWith("..") || isAbsolute(ancestorRel)) throw new PathError("path escapes its directory", 403);
    return candidate;
  }
  const real = realpathSync(candidate);
  const rel = relative(realBase, real);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new PathError("path escapes its directory", 403);
  return real;
}

/**
 * A contained directory directly under `base`, created when missing (never through a symlink
 * that leaves `base`).
 * @param {string} base
 * @param {string} name
 */
function containedDir(base, name) {
  const path = containedPath(base, name, false);
  if (!existsSync(path)) {
    try {
      mkdirSync(path);
    } catch (error) {
      if (errnoCode(error) !== "EEXIST") throw error;
    }
  }
  const checked = containedPath(base, name, true);
  if (!statSync(checked).isDirectory()) throw new PathError(`${name} is not a directory`, 400);
  return checked;
}

// ---------------------------------------------------------------------------
// Images

/** @param {Uint8Array} bytes */
export function imageSize(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (/** @type {number} */ offset, /** @type {number} */ length) =>
    String.fromCharCode(...bytes.subarray(offset, offset + length));
  // PNG
  if (bytes.length >= 24 && bytes[0] === 0x89 && ascii(1, 3) === "PNG") {
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  // JPEG: walk the markers to the first SOFn.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return null;
      const marker = bytes[offset + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const length = view.getUint16(offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
      }
      offset += 2 + length;
    }
    return null;
  }
  // WebP
  if (bytes.length >= 30 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    const chunk = ascii(12, 4);
    if (chunk === "VP8 ") {
      return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    }
    if (chunk === "VP8L") {
      const bits = view.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8X") {
      const w = bytes[24] | (bytes[25] << 8) | (bytes[26] << 16);
      const h = bytes[27] | (bytes[28] << 8) | (bytes[29] << 16);
      return { width: w + 1, height: h + 1 };
    }
  }
  return null;
}

/**
 * @param {Uint8Array} bytes
 * @returns {".png" | ".jpg" | ".webp" | null}
 */
function sniffExtension(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return ".png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return ".jpg";
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP"
  ) {
    return ".webp";
  }
  return null;
}

/**
 * Decodes a `data:image/...;base64,` URL.
 * @param {unknown} dataUrl
 * @param {number} maxBytes
 */
export function decodeDataUrl(dataUrl, maxBytes) {
  if (typeof dataUrl !== "string") throw new PathError("data URL expected", 400);
  const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!match) throw new PathError("unsupported data URL", 400);
  // base64 is 4/3 the size of the bytes.
  if ((match[2].length * 3) / 4 > maxBytes + 4) throw new PathError("image too large", 400);
  const bytes = new Uint8Array(Buffer.from(match[2], "base64"));
  if (bytes.length > maxBytes) throw new PathError("image too large", 400);
  if (!sniffExtension(bytes)) throw new PathError("not an image", 400);
  return bytes;
}

/**
 * @typedef {object} ElementsDocument
 * @property {number} [width]
 * @property {number} [height]
 * @property {number} [scale]
 * @property {Array<{ id?: string, role?: string, subrole?: string, label?: string, title?: string, identifier?: string, value?: string, frame: [number, number, number, number] }>} elements
 */

/**
 * @typedef {object} Screen
 * @property {string} id
 * @property {"dir" | "upload"} source
 * @property {"image" | "html" | "url"} kind
 * @property {string} name
 * @property {string} stem
 * @property {string} url  Studio-relative for images; PreviewPort-relative path for html/url screens.
 * @property {number} width
 * @property {number} height
 * @property {ElementsDocument | null} elements
 * @property {string} [html]
 * @property {string} [originLabel]
 */

/**
 * @param {string} dir
 * @param {string} stem
 * @returns {ElementsDocument | null}
 */
function readElements(dir, stem) {
  const name = `${stem}.elements.json`;
  let path;
  try {
    path = containedPath(dir, name, true);
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || !Array.isArray(parsed.elements)) return null;
    const elements = parsed.elements.filter(
      (/** @type {{ frame?: unknown }} */ element) =>
        Array.isArray(element?.frame) &&
        element.frame.length === 4 &&
        element.frame.every((/** @type {unknown} */ value) => typeof value === "number" && Number.isFinite(value)),
    );
    return { width: parsed.width, height: parsed.height, scale: parsed.scale, elements };
  } catch {
    return null;
  }
}

/**
 * @param {string | null} base
 * @param {"dir" | "upload"} source
 * @param {{ width: number, height: number }} [viewport]
 * @returns {Screen[]}
 */
export function listScreens(base, source, viewport = { width: 1440, height: 900 }) {
  if (!base || !existsSync(base)) return [];
  /** @type {Screen[]} */
  const screens = [];
  for (const name of readdirSync(base).sort()) {
    const ext = extname(name).toLowerCase();
    if (!(/** @type {readonly string[]} */ (IMAGE_EXTENSIONS)).includes(ext)) continue;
    let path;
    try {
      path = containedPath(base, name, true);
    } catch {
      continue;
    }
    if (!statSync(path).isFile()) continue;
    const head = new Uint8Array(readFileSync(path).subarray(0, 64 * 1024));
    const size = imageSize(head);
    if (!size) continue;
    const stem = basename(name, extname(name));
    screens.push({
      id: `${source}:${name}`,
      source,
      kind: "image",
      name,
      stem,
      url: `/api/image/${source}/${encodeURIComponent(name)}`,
      width: size.width,
      height: size.height,
      elements: readElements(base, stem),
    });
  }
  if (source === "dir") {
    for (const name of readdirSync(base).sort()) {
      if (!/\.(html?|HTML?)$/i.test(name)) continue;
      let path;
      try {
        path = containedPath(base, name, true);
      } catch {
        continue;
      }
      if (!statSync(path).isFile()) continue;
      screens.push({
        id: `dir:${name}`,
        source,
        kind: "html",
        name,
        stem: basename(name, extname(name)),
        url: `${LOCAL_PREFIX}${encodeURIComponent(name)}`,
        width: viewport.width,
        height: viewport.height,
        elements: null,
      });
    }
  }
  return screens;
}

// ---------------------------------------------------------------------------
// Export

/**
 * @typedef {object} Annotation
 * @property {string} id
 * @property {number} n  Immutable, monotonically assigned display number.
 * @property {string} screenId
 * @property {"element" | "pin" | "rect" | "square"} kind
 * @property {[number, number, number, number]} rect
 * @property {Record<string, string> | null} [element]
 * @property {string[]} [tags]
 * @property {string} [comment]
 * @property {string} [route]
 * @property {string} [viewport]
 * @property {string} [motion]
 * @property {string} [selector]
 */

const KINDS = new Set(["element", "pin", "rect", "square"]);

/**
 * Validates the browser-measured sizes of live (HTML / URL) screens sent with an export: the
 * viewport-preset width and the Full-page height. Unknown ids and image screens are ignored, so
 * images always keep the pixel size of the file on disk.
 * @param {unknown} raw
 * @param {Array<{ id: string, kind?: string }>} screens
 * @returns {Record<string, { width: number, height: number }>}
 */
export function sanitizeScreenSizes(raw, screens) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new PathError("screenSizes must be an object", 400);
  const byId = new Map(screens.map((s) => [s.id, s]));
  /** @type {Record<string, { width: number, height: number }>} */
  const sizes = {};
  for (const [screenId, size] of Object.entries(/** @type {Record<string, unknown>} */ (raw))) {
    const screen = byId.get(screenId);
    if (!screen || (screen.kind !== "html" && screen.kind !== "url")) continue;
    if (!size || typeof size !== "object" || Array.isArray(size)) throw new PathError(`screenSizes[${JSON.stringify(screenId)}] must be an object`, 400);
    const { width, height } = /** @type {Record<string, unknown>} */ (size);
    if (typeof width !== "number" || !Number.isInteger(width) || width < 160 || width > 8192) {
      throw new PathError(`screenSizes[${JSON.stringify(screenId)}].width must be an integer from 160 to 8192`, 400);
    }
    if (typeof height !== "number" || !Number.isInteger(height) || height < 160 || height > 16384) {
      throw new PathError(`screenSizes[${JSON.stringify(screenId)}].height must be an integer from 160 to 16384`, 400);
    }
    sizes[screenId] = { width, height };
  }
  return sizes;
}

/**
 * @param {unknown} input
 * @returns {Annotation[]}
 */
function sanitizeAnnotations(input) {
  if (!Array.isArray(input)) throw new PathError("annotations must be an array", 400);
  if (input.length > 5000) throw new PathError("too many annotations", 400);
  return input.map((raw, index) => {
    const a = /** @type {Record<string, unknown>} */ (raw);
    if (typeof a?.screenId !== "string" || !KINDS.has(/** @type {string} */ (a.kind))) {
      throw new PathError(`annotation ${index} is malformed`, 400);
    }
    const rect = a.rect;
    if (!Array.isArray(rect) || rect.length !== 4 || !rect.every((v) => typeof v === "number" && Number.isFinite(v))) {
      throw new PathError(`annotation ${index} has a bad rect`, 400);
    }
    const id = typeof a.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(a.id) ? a.id : `a${index + 1}`;
    const element =
      a.element && typeof a.element === "object"
        ? Object.fromEntries(
            Object.entries(/** @type {Record<string, unknown>} */ (a.element))
              .filter(([, v]) => typeof v === "string")
              .map(([k, v]) => [k, String(v).slice(0, 500)]),
          )
        : null;
    /** @type {Annotation} */
    const annotation = {
      id,
      n: typeof a.n === "number" && Number.isInteger(a.n) && a.n > 0 ? a.n : index + 1,
      screenId: a.screenId,
      kind: /** @type {Annotation["kind"]} */ (a.kind),
      rect: /** @type {Annotation["rect"]} */ (rect.map((v) => Math.round(/** @type {number} */ (v)))),
      element,
      tags: Array.isArray(a.tags) ? a.tags.filter((t) => typeof t === "string").map((t) => String(t).slice(0, 40)) : [],
      comment: typeof a.comment === "string" ? a.comment.slice(0, 20000) : "",
      route: typeof a.route === "string" ? a.route.slice(0, 500) : undefined,
      viewport: typeof a.viewport === "string" ? a.viewport.slice(0, 40) : undefined,
      motion: typeof a.motion === "string" ? a.motion.trim().slice(0, 500) : "",
    };
    if (typeof a.selector === "string" && a.selector) annotation.selector = a.selector.slice(0, 500);
    return annotation;
  });
}

/** @param {string} text */
function safeStem(text) {
  const stem = text.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return (stem || "screen").slice(0, 120);
}

/** @param {string} prefix @param {string} seed */
function hashKey(prefix, seed) {
  return `ui-fixer:${prefix}:${createHash("sha256").update(seed).digest("hex").slice(0, 16)}`;
}

/**
 * The next free round number under `<out>/rounds` (round-001, round-002, ...).
 * @param {string} roundsDir
 */
export function nextRoundNumber(roundsDir) {
  let highest = 0;
  if (existsSync(roundsDir)) {
    for (const name of readdirSync(roundsDir)) {
      const match = /^round-(\d{3,})$/.exec(name);
      if (match) highest = Math.max(highest, Number(match[1]));
    }
  }
  return highest + 1;
}

/** @param {number} round */
export function roundName(round) {
  return `round-${String(round).padStart(3, "0")}`;
}

// ---------------------------------------------------------------------------
// HTML

/** @param {"index.html" | "style.css" | "app.js" | "format.js" | "preview-bridge.js"} name */
function readPublic(name) {
  return readFileSync(join(PUBLIC_DIR, name), "utf8");
}

/**
 * JSON that is safe inside a <script> element.
 * @param {unknown} value
 */
function scriptJson(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .split(String.fromCharCode(0x2028))
    .join("\\u2028")
    .split(String.fromCharCode(0x2029))
    .join("\\u2029");
}

/** @param {string} text */
function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * @param {Record<string, unknown>} config
 * @param {string | null} nonce
 * @param {boolean} inline
 */
export function renderIndex(config, nonce, inline) {
  let html = readPublic("index.html");
  const nonceAttr = nonce ? ` nonce="${nonce}"` : "";
  const configTag = `<script id="ui-fixer-config"${nonceAttr}>window.__UI_FIXER__ = ${scriptJson(config)};</script>`;
  html = html.replace("<!--UI_FIXER_TITLE-->", () => escapeHtml(String(config.title ?? "UI Fixer")));
  if (inline) {
    const safe = (/** @type {string} */ code) => code.replace(/<\/script/gi, "<\\/script");
    html = html
      .replace('<link rel="stylesheet" href="style.css" />', () => `<style>${readPublic("style.css")}</style>`)
      .replace('<script src="format.js"></script>', () => `<script>${safe(readPublic("format.js"))}</script>`)
      .replace('<script src="app.js"></script>', () => `<script>${safe(readPublic("app.js"))}</script>`);
  }
  return html.replace("<!--UI_FIXER_CONFIG-->", () => configTag);
}

/**
 * Inserts `tag` as early as possible in an HTML document without triggering quirks mode:
 * right after `<head>`, else after `<html>`, else after the doctype, else at the start.
 * Works on a latin1 view so any byte encoding survives untouched.
 * @param {string} html
 * @param {string} tag
 */
export function injectIntoHtml(html, tag) {
  for (const pattern of [/<head(?:\s[^>]*)?>/i, /<html(?:\s[^>]*)?>/i, /<!doctype[^>]*>/i]) {
    const match = pattern.exec(html);
    if (match) {
      const at = match.index + match[0].length;
      return html.slice(0, at) + tag + html.slice(at);
    }
  }
  return tag + html;
}

/**
 * @param {Options} options
 */
export function buildStatic(options) {
  if (!options.buildStatic) throw new UsageError("--build-static needs a path");
  if (options.url) throw new UsageError("--build-static cannot embed a live --url dev server; use --dir or --html");
  /** @type {Screen[]} */
  const screens = [];
  if (options.dir) {
    const dir = options.dir;
    screens.push(...listScreens(dir, "dir", options.viewport).map((screen) => {
      const path = containedPath(dir, screen.name, true);
      if (screen.kind === "html") return { ...screen, url: "", html: readFileSync(path, "utf8") };
      const ext = extname(screen.name).toLowerCase();
      const data = readFileSync(path).toString("base64");
      return { ...screen, url: `data:${MIME[ext]};base64,${data}` };
    }));
  }
  if (options.html) {
    screens.push({
      id: `html:${basename(options.html)}`,
      source: "dir",
      kind: "html",
      name: basename(options.html),
      stem: basename(options.html, extname(options.html)),
      url: "",
      width: options.viewport.width,
      height: options.viewport.height,
      elements: null,
      html: readFileSync(options.html, "utf8"),
    });
  }
  const staticSeed = `${options.title}\0${screens.map((s) => `${s.name}:${s.kind}:${s.width}x${s.height}`).join("\0")}`;
  const hasHtml = screens.some((screen) => screen.kind === "html");
  const html = renderIndex(
    {
      mode: "static",
      staticMode: true,
      title: options.title,
      token: null,
      screens: screens.map((screen) => ({ ...screen, url: screen.kind === "image" ? screen.url : "", html: screen.html })),
      apiBase: "",
      previewOrigin: null,
      // The preview bridge is inlined into each srcdoc prototype (sandbox="allow-scripts", opaque origin).
      bridgeSource: hasHtml ? readPublic("preview-bridge.js") : null,
      lang: options.lang,
      langExplicit: options.langExplicit,
      storageKey: hashKey("static", staticSeed),
    },
    null,
    true,
  );
  mkdirSync(dirname(options.buildStatic), { recursive: true });
  writeFileSync(options.buildStatic, html);
  return { path: options.buildStatic, screens: screens.length, bytes: Buffer.byteLength(html) };
}

// ---------------------------------------------------------------------------
// HTTP adapter: node:http <-> WHATWG Request/Response (identical on Node and Bun)

/**
 * @typedef {object} RequestContext
 * @property {string | undefined} host  The raw Host header.
 * @property {URL} url  Parsed request target (pathname is NOT normalised for `//` prefixes).
 */

/** @typedef {(request: Request, context: RequestContext) => Promise<Response>} WebHandler */

/**
 * @param {unknown} body
 * @param {number} [status]
 */
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

/** @param {unknown} error */
function errorResponse(error) {
  if (error instanceof PathError) return json({ error: error.message }, error.status);
  if (error instanceof RequestTooLargeError) return json({ error: error.message }, 413);
  if (error instanceof SyntaxError) return json({ error: "invalid JSON" }, 400);
  console.error(error);
  return json({ error: "internal error" }, 500);
}

/**
 * Streams an IncomingMessage body with a byte cap; overflow errors the stream with RequestTooLargeError.
 * @param {import("node:http").IncomingMessage} req
 * @param {number} limit
 */
function limitedBody(req, limit) {
  const state = { total: 0, settled: false };
  const stream = new ReadableStream({
    start(controller) {
      req.on("data", (/** @type {Buffer} */ chunk) => {
        if (state.settled) return;
        state.total += chunk.length;
        if (state.total > limit) {
          state.settled = true;
          controller.error(new RequestTooLargeError());
          req.resume();
          return;
        }
        controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        if ((controller.desiredSize ?? 1) <= 0) req.pause();
      });
      req.once("end", () => {
        if (state.settled) return;
        state.settled = true;
        controller.close();
      });
      req.once("error", (error) => {
        if (state.settled) return;
        state.settled = true;
        controller.error(error);
      });
    },
    pull() {
      req.resume();
    },
    cancel() {
      state.settled = true;
      req.resume();
    },
  });
  return {
    stream,
    /** Drains whatever the handler did not read so the keep-alive connection stays usable. */
    discard() {
      state.settled = true;
      req.resume();
    },
  };
}

/**
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:http").ServerResponse} res
 * @param {Response} response
 */
async function sendWebResponse(req, res, response) {
  /** @type {Record<string, string | string[]>} */
  const head = {};
  response.headers.forEach((value, key) => {
    if (key !== "set-cookie") head[key] = value;
  });
  const cookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  if (cookies.length) head["set-cookie"] = cookies;
  res.writeHead(response.status, head);
  if (req.method === "HEAD" || !response.body || response.status === 204 || response.status === 304) {
    res.end();
    if (response.body) response.body.cancel().catch(() => {});
    return;
  }
  let closed = false;
  res.once("close", () => {
    closed = true;
  });
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (closed) {
        await reader.cancel().catch(() => {});
        return;
      }
      if (!res.write(value)) {
        await new Promise((resume) => {
          const finish = () => {
            res.off("drain", finish);
            res.off("close", finish);
            resume(undefined);
          };
          res.once("drain", finish);
          res.once("close", finish);
        });
      }
    }
    res.end();
  } catch {
    res.destroy();
  }
}

/**
 * @param {WebHandler} handler
 * @param {(socket: import("node:net").Socket) => void} track
 */
function createWebServer(handler, track) {
  const server = createServer((req, res) => {
    void (async () => {
      /** @type {Response} */
      let response;
      /** @type {ReturnType<typeof limitedBody> | null} */
      let body = null;
      try {
        const rawUrl = req.url || "/";
        const declared = Number(req.headers["content-length"] || 0);
        if (declared > MAX_REQUEST_BYTES) {
          res.setHeader("connection", "close");
          response = json({ error: "request too large" }, 413);
        } else if (!rawUrl.startsWith("/")) {
          response = json({ error: "bad request target" }, 400);
        } else {
          const method = (req.method || "GET").toUpperCase();
          const headers = new Headers();
          for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
            try {
              headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
            } catch {}
          }
          /** @type {RequestInit & { duplex?: "half" }} */
          const init = { method, headers };
          if (method !== "GET" && method !== "HEAD") {
            body = limitedBody(req, MAX_REQUEST_BYTES);
            init.body = body.stream;
            init.duplex = "half";
          }
          const url = new URL(`http://127.0.0.1${rawUrl}`);
          const request = new Request(url, init);
          response = await handler(request, { host: req.headers.host, url });
        }
      } catch (error) {
        response = errorResponse(error);
      }
      try {
        await sendWebResponse(req, res, response);
      } catch {
        res.destroy();
      }
      if (body && !req.complete) body.discard();
    })();
  });
  server.on("connection", track);
  // Upgrades on these servers are never legitimate (the preview relay runs in front of them).
  server.on("upgrade", (_req, socket) => socket.destroy());
  return server;
}

/**
 * @param {import("node:http").Server | import("node:net").Server} server
 * @param {number} port
 * @returns {Promise<number>}
 */
function listenLoopback(server, port) {
  return new Promise((resolveListen, rejectListen) => {
    const onError = (/** @type {Error} */ error) => rejectListen(error);
    server.once("error", onError);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onError);
      const address = server.address();
      resolveListen(typeof address === "object" && address ? address.port : port);
    });
  });
}

// ---------------------------------------------------------------------------
// Preview origin helpers

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "cache-control": "no-store",
  "cross-origin-resource-policy": "same-origin",
};

/** @param {number} port */
function loopbackHosts(port) {
  return [`127.0.0.1:${port}`, `localhost:${port}`];
}

/** @param {number} port */
function loopbackOrigins(port) {
  return [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
}

/**
 * Rewrites a CSP header for a page served on PreviewPort: drops `frame-ancestors` (re-adding one
 * that only allows the Studio origins) and makes sure the same-origin bridge script may load.
 * @param {string | null} value
 * @param {string[]} studioOrigins
 * @returns {{ csp: string, nonce: string | null }}
 */
export function adjustPreviewCsp(value, studioOrigins) {
  const ancestors = `frame-ancestors ${studioOrigins.join(" ")}`;
  if (!value || !value.trim()) return { csp: ancestors, nonce: null };
  /** @type {string | null} */
  let nonce = null;
  const policies = value.split(",").map((policy) => {
    const directives = policy
      .split(";")
      .map((directive) => directive.trim())
      .filter(Boolean)
      .filter((directive) => !/^frame-ancestors(?:\s|$)/i.test(directive));
    const findDirective = (/** @type {string} */ name) =>
      directives.findIndex((directive) => directive.toLowerCase().split(/\s+/)[0] === name);
    let index = findDirective("script-src-elem");
    if (index < 0) index = findDirective("script-src");
    if (index < 0) index = findDirective("default-src");
    if (index >= 0) {
      const sources = directives[index].split(/\s+/).slice(1);
      const lower = sources.map((source) => source.toLowerCase());
      const existingNonce = sources.find((source) => /^'nonce-[^']+'$/i.test(source));
      if (existingNonce) {
        nonce = nonce ?? existingNonce.slice(7, -1);
      } else if (lower.includes("'strict-dynamic'")) {
        nonce = nonce ?? randomBytes(16).toString("base64");
        directives[index] += ` 'nonce-${nonce}'`;
      } else if (!lower.includes("'self'") && !lower.includes("*")) {
        directives[index] = lower.includes("'none'")
          ? `${directives[index].split(/\s+/)[0]} 'self'`
          : `${directives[index]} 'self'`;
      }
    }
    directives.push(ancestors);
    return directives.join("; ");
  });
  return { csp: policies.join(", "), nonce };
}

/**
 * @param {string} studioOrigin
 * @param {string | null} nonce
 */
function bridgeTag(studioOrigin, nonce) {
  const nonceAttr = nonce ? ` nonce="${escapeHtml(nonce)}"` : "";
  return `<script src="${BRIDGE_PATH}" data-studio-origin="${escapeHtml(studioOrigin)}"${nonceAttr}></script>`;
}

/**
 * @param {Uint8Array} bytes
 * @param {string} tag
 */
function injectIntoHtmlBytes(bytes, tag) {
  const text = Buffer.from(bytes).toString("latin1");
  return Buffer.from(injectIntoHtml(text, tag), "latin1");
}

/**
 * Forwards an HTTP request to the loopback --url upstream.
 * @param {Request} request
 * @param {URL} incoming
 * @param {URL} upstream
 * @param {string[]} previewOrigins
 * @param {string[]} studioOrigins
 * @param {string} studioOrigin
 */
async function proxyRequest(request, incoming, upstream, previewOrigins, studioOrigins, studioOrigin) {
  if (incoming.pathname.startsWith("//") || incoming.pathname.startsWith("/\\")) {
    return json({ error: "invalid proxy path" }, 400);
  }
  const headers = new Headers();
  const stripped = new Set([
    "host",
    "x-ui-fixer-token",
    "connection",
    "keep-alive",
    "transfer-encoding",
    "accept-encoding",
    "content-length",
    "upgrade",
    "te",
    "trailer",
    "expect",
    "proxy-connection",
    "proxy-authorization",
    "http2-settings",
  ]);
  request.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (stripped.has(lower)) return;
    if (lower === "origin" || lower === "referer") {
      let rewritten = value;
      for (const local of previewOrigins) {
        if (rewritten === local || rewritten.startsWith(`${local}/`)) rewritten = upstream.origin + rewritten.slice(local.length);
      }
      headers.set(key, rewritten);
      return;
    }
    headers.set(key, value);
  });
  const target = new URL(upstream.origin);
  target.pathname = incoming.pathname;
  target.search = incoming.search;
  if (target.origin !== upstream.origin) return json({ error: "invalid proxy target" }, 400);
  /** @type {Response} */
  let response;
  try {
    /** @type {RequestInit & { duplex?: "half" }} */
    const init = { method: request.method, headers, redirect: "manual" };
    if (request.method !== "GET" && request.method !== "HEAD") {
      init.body = await request.arrayBuffer();
    }
    response = await fetch(target, init);
  } catch (error) {
    if (error instanceof RequestTooLargeError) throw error;
    return json({ error: `upstream dev server unreachable: ${error instanceof Error ? error.message : String(error)}` }, 502);
  }
  const location = response.headers.get("location");
  /** @type {URL | null} */
  let redirected = null;
  if (response.status >= 300 && response.status < 400 && location) {
    try {
      redirected = new URL(location, upstream.origin);
    } catch {
      return json({ error: "upstream redirect outside loopback target blocked" }, 403);
    }
    if (
      redirected.origin !== upstream.origin ||
      redirected.pathname.startsWith("//") ||
      redirected.pathname.startsWith("/\\")
    ) {
      response.body?.cancel().catch(() => {});
      return json({ error: "upstream redirect outside loopback target blocked" }, 403);
    }
  }
  const responseHeaders = new Headers();
  response.headers.forEach((value, key) => {
    if (key !== "set-cookie") responseHeaders.set(key, value);
  });
  const cookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  for (const cookie of cookies) responseHeaders.append("set-cookie", cookie);
  for (const name of ["content-encoding", "content-length", "transfer-encoding", "x-frame-options", "connection", "keep-alive"]) {
    responseHeaders.delete(name);
  }
  if (redirected) {
    responseHeaders.set("location", `${redirected.pathname}${redirected.search}${redirected.hash}`);
  }
  const contentType = (responseHeaders.get("content-type") || "").toLowerCase();
  const isHtml = contentType.includes("text/html");
  const existingCsp = responseHeaders.get("content-security-policy");
  const adjusted = adjustPreviewCsp(existingCsp, studioOrigins);
  responseHeaders.set("content-security-policy", adjusted.csp);
  const noBody = request.method === "HEAD" || response.status === 204 || response.status === 304;
  if (noBody) {
    response.body?.cancel().catch(() => {});
    return new Response(null, { status: response.status, headers: responseHeaders });
  }
  if (isHtml && request.method === "GET" && !redirected) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    const injected = injectIntoHtmlBytes(bytes, bridgeTag(studioOrigin, adjusted.nonce));
    return new Response(injected, { status: response.status, headers: responseHeaders });
  }
  return new Response(response.body, { status: response.status, headers: responseHeaders });
}

// ---------------------------------------------------------------------------
// WebSocket upgrade relay (PreviewPort -> loopback --url upstream)

/**
 * @typedef {object} RawHead
 * @property {string} method
 * @property {string} target
 * @property {string} version
 * @property {Array<[string, string]>} headers
 */

/**
 * @param {string} text  The request head (without the terminating blank line), latin1.
 * @returns {RawHead | null}
 */
export function parseRequestHead(text) {
  const lines = text.split("\r\n");
  // Control bytes (bare CR, bare LF, NUL, ...) never reach the upstream; HTAB is allowed in values.
  if (/[\x00-\x1f\x7f]/.test(lines[0] || "")) return null;
  const first = /^([A-Z]+) (\S+) (HTTP\/1\.[01])$/.exec(lines[0] || "");
  if (!first) return null;
  /** @type {Array<[string, string]>} */
  const headers = [];
  for (const line of lines.slice(1)) {
    // obs-fold (RFC 9112 5.2) and any CTL other than HTAB make the whole head invalid.
    if (/^[ \t]/.test(line) || /[\x00-\x08\x0a-\x1f\x7f]/.test(line)) return null;
    const colon = line.indexOf(":");
    if (colon <= 0) return null;
    const name = line.slice(0, colon);
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) return null;
    headers.push([name, line.slice(colon + 1).trim()]);
  }
  return { method: first[1], target: first[2], version: first[3], headers };
}

/** @param {RawHead} head @param {string} name */
function headerValue(head, name) {
  const lower = name.toLowerCase();
  const found = head.headers.find(([key]) => key.toLowerCase() === lower);
  return found ? found[1] : null;
}

/** @param {RawHead} head */
function isWebSocketUpgrade(head) {
  const upgrade = (headerValue(head, "upgrade") || "").toLowerCase();
  const connection = (headerValue(head, "connection") || "").toLowerCase();
  return upgrade.split(",").some((token) => token.trim() === "websocket") && connection.split(",").some((token) => token.trim() === "upgrade");
}

/**
 * Builds the request head sent upstream: path, query and Sec-WebSocket-* headers are preserved;
 * Host is rewritten to the upstream loopback host, and Origin is rewritten to the upstream origin
 * only when it is one of the preview origins (like proxyRequest). Any other Origin is forwarded
 * unchanged, so the upstream's own Origin check still sees it; the CSRF header never leaves.
 * @param {RawHead} head
 * @param {URL} upstream
 * @param {string[]} [previewOrigins]
 */
export function rewriteUpgradeHead(head, upstream, previewOrigins = []) {
  const lines = [`GET ${head.target} HTTP/1.1`, `Host: ${upstream.host}`];
  for (const [name, value] of head.headers) {
    const lower = name.toLowerCase();
    if (lower === "host" || lower === "x-ui-fixer-token" || lower === "proxy-authorization") continue;
    if (lower === "origin" && previewOrigins.includes(value)) {
      lines.push(`Origin: ${upstream.origin}`);
      continue;
    }
    lines.push(`${name}: ${value}`);
  }
  return `${lines.join("\r\n")}\r\n\r\n`;
}

/**
 * @param {import("node:net").Socket} socket
 * @param {number} status
 * @param {string} message
 */
function rejectRaw(socket, status, message) {
  const reasons = /** @type {Record<number, string>} */ ({ 400: "Bad Request", 403: "Forbidden", 404: "Not Found", 502: "Bad Gateway" });
  const body = JSON.stringify({ error: message });
  try {
    socket.end(
      `HTTP/1.1 ${status} ${reasons[status] || "Error"}\r\ncontent-type: application/json; charset=utf-8\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`,
    );
  } catch {
    socket.destroy();
  }
}

// ---------------------------------------------------------------------------
// Server

/**
 * @typedef {object} RunningServer
 * @property {string} url  Studio URL (http://127.0.0.1:<studioPort>/).
 * @property {number} port  Studio port.
 * @property {string} token  CSRF token (only ever embedded in Studio GET /).
 * @property {string} studioOrigin
 * @property {number} previewPort
 * @property {string} previewOrigin
 * @property {() => Promise<void>} stop
 */

/**
 * Starts the Studio and Preview servers on two distinct loopback ports.
 * @param {Partial<Options> & { out: string }} input
 * @returns {Promise<RunningServer>}
 */
export async function startServer(input) {
  /** @type {Options} */
  const options = {
    dir: input.dir ?? null,
    html: input.html ?? null,
    url: input.url ?? null,
    viewport: input.viewport ?? { width: 1440, height: 900 },
    out: input.out,
    title: input.title ?? "UI Fixer",
    port: input.port ?? 0,
    previewPort: input.previewPort ?? 0,
    open: input.open ?? false,
    buildStatic: null,
    lang: input.lang ?? "en",
    langExplicit: input.langExplicit ?? false,
  };
  if (!options.dir && !options.html && !options.url) throw new UsageError("provide --dir, --html, or --url");
  if (options.dir && (!existsSync(options.dir) || !statSync(options.dir).isDirectory())) {
    throw new UsageError(`--dir is not a directory: ${options.dir}`);
  }
  if (options.html && (!existsSync(options.html) || !statSync(options.html).isFile())) {
    throw new UsageError(`--html is not a file: ${options.html}`);
  }
  const upstream = options.url ? validateLoopbackUrl(options.url) : null;
  const htmlBaseDir = options.dir ?? (options.html ? dirname(options.html) : null);
  const htmlOutsideDir = Boolean(
    options.dir &&
      options.html &&
      (() => {
        const rel = relative(resolve(/** @type {string} */ (options.dir)), resolve(/** @type {string} */ (options.html)));
        return rel.startsWith("..") || isAbsolute(rel);
      })(),
  );
  mkdirSync(options.out, { recursive: true });
  const uploads = containedDir(options.out, "uploads");
  const token = randomBytes(24).toString("hex");
  const bridgeSource = readPublic("preview-bridge.js");

  /** @type {Set<import("node:net").Socket>} */
  const sockets = new Set();
  const track = (/** @type {import("node:net").Socket} */ socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };

  // Ports are assigned once the listeners are up; handlers only run after that.
  let studioPort = 0;
  let previewPort = 0;
  const studioOrigins = () => loopbackOrigins(studioPort);
  const previewOrigins = () => loopbackOrigins(previewPort);

  /** @param {string | undefined} host */
  const previewOriginFor = (host) =>
    host && host.toLowerCase().startsWith("localhost:") ? `http://localhost:${previewPort}` : `http://127.0.0.1:${previewPort}`;

  const allScreens = () => {
    const screens = [...listScreens(options.dir, "dir", options.viewport), ...listScreens(uploads, "upload")];
    if (options.html) {
      screens.unshift({
        id: `html:${basename(options.html)}`,
        source: "dir",
        kind: "html",
        name: basename(options.html),
        stem: basename(options.html, extname(options.html)),
        url: `${LOCAL_PREFIX}${encodeURIComponent(basename(options.html))}`,
        width: options.viewport.width,
        height: options.viewport.height,
        elements: null,
      });
    }
    if (upstream) {
      screens.push({
        id: "url:live",
        source: "dir",
        kind: "url",
        name: upstream.host,
        stem: "live",
        url: `${upstream.pathname}${upstream.search}${upstream.hash}`,
        width: options.viewport.width,
        height: options.viewport.height,
        elements: null,
        originLabel: upstream.origin,
      });
    }
    return screens;
  };

  /** @returns {Record<string, unknown> | null} */
  const loadSession = () => {
    try {
      const path = containedPath(options.out, "feedback.json", true);
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      return null;
    }
  };

  /**
   * @param {Request} request
   * @param {number} limit
   * @returns {Promise<Record<string, unknown>>}
   */
  const readBody = async (request, limit) => {
    const length = Number(request.headers.get("content-length") ?? "0");
    if (length > limit) throw new PathError("request too large", 400);
    const text = await request.text();
    if (text.length > limit) throw new PathError("request too large", 400);
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") throw new PathError("JSON object expected", 400);
    return parsed;
  };

  // ------------------------------------------------------------------ Studio

  /** @type {WebHandler} */
  const studioHandler = async (request, { host, url }) => {
    // DNS rebinding: only our own host name.
    if (!host || !loopbackHosts(studioPort).includes(host.toLowerCase())) return json({ error: "bad host" }, 403);
    const studioOrigin = `http://${host.toLowerCase()}`;
    const fetchSite = request.headers.get("sec-fetch-site");
    try {
      if (request.method === "GET" || request.method === "HEAD") {
        // Cross-origin reads (e.g. a page on PreviewPort, which is same-site) are refused outright;
        // only top-level navigations to the Studio page itself may come from elsewhere.
        if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
          const navigate = request.headers.get("sec-fetch-mode") === "navigate";
          if (!(navigate && (url.pathname === "/" || url.pathname === "/index.html"))) {
            return json({ error: "cross-origin request refused" }, 403);
          }
        }
        if (url.pathname === "/" || url.pathname === "/index.html") {
          const nonce = randomBytes(16).toString("base64");
          const previewOrigin = previewOriginFor(host);
          const html = renderIndex(
            {
              mode: "server",
              staticMode: false,
              title: options.title,
              token,
              lang: options.lang,
              langExplicit: options.langExplicit,
              storageKey: hashKey("session", options.out),
              apiBase: "",
              studioOrigin,
              previewOrigin,
              screens: upstream ? allScreens().filter((screen) => screen.kind === "url") : undefined,
            },
            nonce,
            false,
          );
          return new Response(html, {
            headers: {
              ...SECURITY_HEADERS,
              "content-type": "text/html; charset=utf-8",
              "content-security-policy": `default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self' blob: ${previewOrigin}; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
            },
          });
        }
        if (url.pathname === "/favicon.ico") {
          return new Response(null, { status: 204, headers: SECURITY_HEADERS });
        }
        const asset = /** @type {Record<string, string>} */ ({ "/style.css": "text/css", "/app.js": "text/javascript", "/format.js": "text/javascript" })[
          url.pathname
        ];
        if (asset) {
          const name = /** @type {"style.css" | "app.js" | "format.js"} */ (url.pathname.slice(1));
          return new Response(readPublic(name), {
            headers: { ...SECURITY_HEADERS, "content-type": `${asset}; charset=utf-8` },
          });
        }
        if (url.pathname === "/api/screens") {
          const session = loadSession();
          return json({
            title: options.title,
            screens: allScreens(),
            session,
            round: session && typeof session.round === "number" ? session.round : 0,
          });
        }
        const image = /^\/api\/image\/([^/]+)\/([^/]+)$/.exec(url.pathname);
        if (image) {
          const source = image[1];
          if (source !== "dir" && source !== "upload") return json({ error: "unknown source" }, 400);
          let name;
          try {
            name = decodeURIComponent(image[2]);
          } catch {
            return json({ error: "bad name" }, 400);
          }
          const ext = extname(name).toLowerCase();
          if (!MIME[ext]) return json({ error: "not an image" }, 400);
          const imageBase = source === "dir" ? options.dir : uploads;
          if (!imageBase) return json({ error: "not found" }, 404);
          const path = containedPath(imageBase, name, true);
          if (!lstatSync(path).isFile()) return json({ error: "not a file" }, 400);
          return new Response(readFileSync(path), { headers: { ...SECURITY_HEADERS, "content-type": MIME[ext] } });
        }
        if (url.pathname.startsWith("/api/image/")) return json({ error: "bad path" }, 400);
        return json({ error: "not found" }, 404);
      }

      if (request.method === "POST") {
        if (request.headers.get("x-ui-fixer-token") !== token) return json({ error: "bad token" }, 403);
        const requestOrigin = request.headers.get("origin");
        if (requestOrigin && !studioOrigins().includes(requestOrigin)) {
          return json({ error: "bad origin" }, 403);
        }
        if (fetchSite && fetchSite !== "same-origin") return json({ error: "cross-site request refused" }, 403);
        if (url.pathname === "/api/upload") {
          const body = await readBody(request, Math.ceil(MAX_UPLOAD_BYTES * 1.4) + 4096);
          const bytes = decodeDataUrl(body.dataUrl, MAX_UPLOAD_BYTES);
          const ext = sniffExtension(bytes) ?? ".png";
          const original = typeof body.name === "string" ? basename(body.name, extname(body.name)) : "pasted";
          const name = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${randomBytes(3).toString("hex")}-${safeStem(original).slice(0, 60)}${ext}`;
          const path = containedPath(uploads, name, false);
          writeFileSync(path, bytes);
          const screen = listScreens(uploads, "upload").find((s) => s.name === name);
          if (!screen) return json({ error: "unreadable image" }, 400);
          return json({ screen });
        }
        if (url.pathname === "/api/export") {
          const body = await readBody(request, MAX_REQUEST_BYTES);
          if (body.lang !== undefined && body.lang !== "en" && body.lang !== "ja") {
            throw new PathError("lang must be en or ja", 400);
          }
          const lang = /** @type {"en" | "ja"} */ (body.lang ?? options.lang);
          const annotations = sanitizeAnnotations(body.annotations);
          const maxN = annotations.reduce((max, a) => Math.max(max, a.n), 0);
          const nextN =
            typeof body.nextN === "number" && Number.isInteger(body.nextN) && body.nextN > maxN && body.nextN < 1e9 ? body.nextN : maxN + 1;
          const screens = allScreens();
          const byId = new Map(screens.map((s) => [s.id, s]));
          const screenSizes = sanitizeScreenSizes(body.screenSizes, screens);
          /** @type {Array<{ screenId: string, name: string, bytes: Uint8Array }>} */
          const annotatedImages = [];
          const images = /** @type {Record<string, unknown>} */ (body.images ?? {});
          for (const [screenId, dataUrl] of Object.entries(images)) {
            const screen = byId.get(screenId);
            if (!screen) continue;
            const bytes = decodeDataUrl(dataUrl, 64 * 1024 * 1024);
            annotatedImages.push({ screenId, name: `${safeStem(screen.stem)}${screen.source === "upload" ? "_upload" : ""}_annotated.png`, bytes });
          }
          const known = new Set(annotations.map((a) => a.id));
          /** @type {Array<{ id: string, name: string, bytes: Uint8Array }>} */
          const cropImages = [];
          const crops = /** @type {Record<string, unknown>} */ (body.crops ?? {});
          for (const [id, dataUrl] of Object.entries(crops)) {
            if (!known.has(id)) continue;
            cropImages.push({ id, name: `${safeStem(id)}.png`, bytes: decodeDataUrl(dataUrl, 32 * 1024 * 1024) });
          }

          // Every export becomes a new, immutable round archive under <out>/rounds/round-NNN/.
          const roundsDir = containedDir(options.out, "rounds");
          let round = nextRoundNumber(roundsDir);
          /** @type {string} */
          let roundDir;
          for (;;) {
            const candidate = containedPath(roundsDir, roundName(round), false);
            try {
              mkdirSync(candidate);
              roundDir = containedPath(roundsDir, roundName(round), true);
              break;
            } catch (error) {
              if (errnoCode(error) !== "EEXIST") throw error;
              round += 1;
            }
          }

          const createdAt = new Date().toISOString();
          const usedScreens = screens
            .filter((s) => annotations.some((a) => a.screenId === s.id))
            .map(({ id, name, width, height, source, kind }) => {
              const measured = screenSizes[id];
              return { id, name, width: measured ? measured.width : width, height: measured ? measured.height : height, source, kind };
            });

          /**
           * Writes feedback.json/feedback.md plus annotated/ and crops/ PNGs under `base`.
           * @param {string} base
           */
          const writeSet = (base) => {
            /** @type {{ annotated: Record<string, string>, crops: Record<string, string> }} */
            const paths = { annotated: {}, crops: {} };
            if (annotatedImages.length) {
              const annotatedDir = containedDir(base, "annotated");
              for (const image of annotatedImages) {
                const path = containedPath(annotatedDir, image.name, false);
                writeFileSync(path, image.bytes);
                paths.annotated[image.screenId] = path;
              }
            }
            if (cropImages.length) {
              const cropsDir = containedDir(base, "crops");
              for (const image of cropImages) {
                const path = containedPath(cropsDir, image.name, false);
                writeFileSync(path, image.bytes);
                paths.crops[image.id] = path;
              }
            }
            const markdown = Format.buildMarkdown({ title: options.title, createdAt, round, screens: usedScreens, annotations, paths, lang });
            const feedback = {
              version: 1,
              title: options.title,
              lang,
              round,
              createdAt,
              nextN,
              dir: options.dir,
              out: options.out,
              screens: usedScreens,
              annotations,
              paths,
            };
            const jsonPath = containedPath(base, "feedback.json", false);
            const mdPath = containedPath(base, "feedback.md", false);
            writeFileSync(jsonPath, `${JSON.stringify(feedback, null, 2)}\n`);
            writeFileSync(mdPath, markdown);
            return { markdown, paths, jsonPath, mdPath };
          };

          const archived = writeSet(roundDir);
          const latest = writeSet(options.out);
          return json({
            markdown: latest.markdown,
            round,
            files: {
              json: latest.jsonPath,
              markdown: latest.mdPath,
              ...latest.paths,
              round: { dir: roundDir, json: archived.jsonPath, markdown: archived.mdPath, ...archived.paths },
            },
          });
        }
        return json({ error: "not found" }, 404);
      }
      return json({ error: "method not allowed" }, 405);
    } catch (error) {
      return errorResponse(error);
    }
  };

  // ------------------------------------------------------------------ Preview

  /**
   * @param {string} relPath
   */
  const resolveLocal = (relPath) => {
    if (!htmlBaseDir) throw new PathError("not found", 404);
    if (htmlOutsideDir && options.html && relPath === basename(options.html)) return realpathSync(options.html);
    try {
      return containedSubpath(htmlBaseDir, relPath, true);
    } catch (error) {
      if (!htmlOutsideDir || !options.html || !(error instanceof PathError) || error.status !== 404) throw error;
      return containedSubpath(dirname(options.html), relPath, true);
    }
  };

  /** @type {WebHandler} */
  const previewHandler = async (request, { host, url }) => {
    if (!host || !loopbackHosts(previewPort).includes(host.toLowerCase())) return json({ error: "bad host" }, 403);
    const studioOrigin = host.toLowerCase().startsWith("localhost:") ? `http://localhost:${studioPort}` : `http://127.0.0.1:${studioPort}`;
    try {
      if (url.pathname === BRIDGE_PATH) {
        if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method not allowed" }, 405);
        return new Response(bridgeSource, {
          headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
        });
      }
      /** @type {string | null} */
      let localPath = null;
      if (url.pathname.startsWith(LOCAL_PREFIX)) localPath = url.pathname.slice(LOCAL_PREFIX.length);
      else if (!upstream && url.pathname.startsWith("/local/")) localPath = url.pathname.slice("/local/".length);
      if (localPath !== null) {
        if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method not allowed" }, 405);
        let relPath;
        try {
          relPath = decodeURIComponent(localPath);
        } catch {
          return json({ error: "bad path" }, 400);
        }
        const path = resolveLocal(relPath);
        const extension = extname(path).toLowerCase();
        const type = LOCAL_MIME[extension];
        if (!type) return json({ error: "unsupported local file type" }, 403);
        if (!lstatSync(path).isFile()) return json({ error: "not a file" }, 400);
        /** @type {Record<string, string>} */
        const headers = { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
        if (extension === ".html" || extension === ".htm") {
          headers["content-security-policy"] = adjustPreviewCsp(null, studioOrigins()).csp;
          const injected = injectIntoHtmlBytes(readFileSync(path), bridgeTag(studioOrigin, null));
          return new Response(request.method === "HEAD" ? null : injected, { headers });
        }
        return new Response(request.method === "HEAD" ? null : readFileSync(path), { headers });
      }
      if (upstream && !url.pathname.startsWith("/__ui-fixer__/")) {
        return await proxyRequest(request, url, upstream, previewOrigins(), studioOrigins(), studioOrigin);
      }
      return json({ error: "not found" }, 404);
    } catch (error) {
      return errorResponse(error);
    }
  };

  /**
   * Every Studio response — including JSON errors and 403 refusals — carries the security headers,
   * so a same-site page (the preview port) cannot even embed or no-cors-load Studio bytes (CORP).
   * @type {WebHandler}
   */
  const hardenedStudioHandler = async (request, context) => {
    const response = await studioHandler(request, context);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (!response.headers.has(name)) response.headers.set(name, value);
    }
    return response;
  };

  const studioServer = createWebServer(hardenedStudioHandler, track);
  const previewInternal = createWebServer(previewHandler, track);

  /**
   * Relays one WebSocket upgrade to the upstream dev server (Vite / Next.js HMR) byte-for-byte.
   * @param {import("node:net").Socket} client
   * @param {RawHead} head
   * @param {Buffer} rest  Bytes received after the request head.
   */
  const relayUpgrade = (client, head, rest) => {
    if (head.headers.filter(([name]) => name.toLowerCase() === "host").length !== 1) return rejectRaw(client, 400, "exactly one Host header required");
    const host = (headerValue(head, "host") || "").toLowerCase();
    if (!loopbackHosts(previewPort).includes(host)) return rejectRaw(client, 403, "bad host");
    // Never launder a foreign Origin into the upstream origin: browsers send Origin on every
    // WebSocket handshake, so only the preview origin (or a non-browser client without one) passes.
    const origins = head.headers.filter(([name]) => name.toLowerCase() === "origin").map(([, value]) => value);
    if (origins.length > 1) return rejectRaw(client, 400, "duplicate origin");
    if (origins.length === 1 && !previewOrigins().includes(origins[0])) return rejectRaw(client, 403, "bad origin");
    if (!upstream) return rejectRaw(client, 404, "no --url upstream to relay to");
    if (head.method !== "GET") return rejectRaw(client, 400, "websocket upgrades must use GET");
    if (!head.target.startsWith("/") || head.target.startsWith("//") || head.target.startsWith("/\\") || head.target.startsWith("/__ui-fixer")) {
      return rejectRaw(client, 400, "invalid relay path");
    }
    const hostname = bareHostname(upstream);
    if (!LOOPBACK_HOSTS.includes(hostname)) return rejectRaw(client, 403, "upstream must be loopback");
    const port = Number(upstream.port || (upstream.protocol === "https:" ? 443 : 80));
    const upstreamSocket =
      upstream.protocol === "https:"
        ? tlsConnect({ host: hostname, port, servername: hostname === "localhost" ? "localhost" : undefined })
        : netConnect({ host: hostname, port });
    track(upstreamSocket);
    let connected = false;
    upstreamSocket.once(upstream.protocol === "https:" ? "secureConnect" : "connect", () => {
      connected = true;
      upstreamSocket.write(rewriteUpgradeHead(head, upstream, previewOrigins()));
      if (rest.length) upstreamSocket.write(rest);
      client.pipe(upstreamSocket);
      upstreamSocket.pipe(client);
      client.resume();
    });
    upstreamSocket.once("error", () => {
      if (!connected) rejectRaw(client, 502, "upstream dev server unreachable");
      else client.destroy();
      upstreamSocket.destroy();
    });
    upstreamSocket.once("close", () => client.destroy());
    client.once("close", () => upstreamSocket.destroy());
    client.once("error", () => upstreamSocket.destroy());
  };

  // PreviewPort front: a plain TCP listener that sends WebSocket upgrades to the relay and every
  // other connection to the internal node:http preview server (Bun's node:http cannot write to
  // upgraded sockets, so the relay never touches an http.Server socket).
  let previewInternalPort = 0;
  const previewFront = createNetServer((client) => {
    track(client);
    let buffered = Buffer.alloc(0);
    const onData = (/** @type {Buffer} */ chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf("\r\n\r\n");
      if (end < 0) {
        if (buffered.length > 64 * 1024) client.destroy();
        return;
      }
      client.off("data", onData);
      client.pause();
      const head = parseRequestHead(buffered.subarray(0, end).toString("latin1"));
      // A malformed head (bare CR/LF, NUL, obs-fold, bad header name) is refused here, before it
      // can reach the WebSocket relay or the internal preview server.
      if (!head) return rejectRaw(client, 400, "malformed request head");
      if (isWebSocketUpgrade(head)) {
        relayUpgrade(client, head, buffered.subarray(end + 4));
        return;
      }
      const inner = netConnect({ host: "127.0.0.1", port: previewInternalPort });
      track(inner);
      inner.write(buffered);
      client.pipe(inner);
      inner.pipe(client);
      client.resume();
      inner.once("error", () => client.destroy());
      inner.once("close", () => client.destroy());
      client.once("close", () => inner.destroy());
    };
    client.on("data", onData);
    client.on("error", () => client.destroy());
  });

  try {
    studioPort = await listenLoopback(studioServer, options.port);
    previewInternalPort = await listenLoopback(previewInternal, 0);
    previewPort = await listenLoopback(previewFront, options.previewPort ?? 0);
  } catch (error) {
    for (const server of [studioServer, previewInternal, previewFront]) {
      try {
        server.close();
      } catch {}
    }
    throw error;
  }

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    const closing = [studioServer, previewInternal, previewFront].map(
      (server) => new Promise((done) => server.close(() => done(undefined))),
    );
    for (const socket of sockets) socket.destroy();
    for (const server of [studioServer, previewInternal]) {
      const closable = /** @type {{ closeAllConnections?: () => void }} */ (/** @type {unknown} */ (server));
      try {
        closable.closeAllConnections?.();
      } catch {}
    }
    await Promise.all(closing);
  };

  return {
    url: `http://127.0.0.1:${studioPort}/`,
    port: studioPort,
    token,
    studioOrigin: `http://127.0.0.1:${studioPort}`,
    previewPort,
    previewOrigin: `http://127.0.0.1:${previewPort}`,
    stop,
  };
}

// ---------------------------------------------------------------------------
// CLI

/**
 * @param {string} platform
 * @param {string} url
 * @returns {string[] | null}
 */
export function openBrowserCommand(platform, url) {
  switch (platform) {
    case "darwin":
      return ["open", url];
    case "linux":
      return ["xdg-open", url];
    case "win32":
      return ["cmd", "/c", "start", "", url];
    default:
      return null;
  }
}

/** @returns {Promise<number>} */
async function main() {
  /** @type {Options} */
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return 2;
  }
  if (options.version) {
    console.log(`ui-fixer ${VERSION}`);
    return 0;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  if (options.dir && (!existsSync(options.dir) || !statSync(options.dir).isDirectory())) {
    console.error(`--dir is not a directory: ${options.dir}`);
    return 2;
  }
  if (options.html && (!existsSync(options.html) || !statSync(options.html).isFile())) {
    console.error(`--html is not a file: ${options.html}`);
    return 2;
  }
  if (options.buildStatic) {
    try {
      const result = buildStatic(options);
      console.log(`ui-fixer: wrote ${result.path} (${result.screens} screens, ${result.bytes} bytes)`);
      return 0;
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      return 2;
    }
  }
  /** @type {RunningServer} */
  let running;
  try {
    running = await startServer(options);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return 2;
  }
  console.log(`ui-fixer: ${running.url}  (preview=${running.previewOrigin}  dir=${options.dir ?? ""}  out=${options.out})`);
  const shouldOpen = options.open ?? Boolean(process.stdout.isTTY);
  if (shouldOpen) {
    const command = openBrowserCommand(process.platform, running.url);
    if (command) {
      try {
        const child = spawn(command[0], command.slice(1), { stdio: "ignore", detached: true });
        child.on("error", () => {});
        child.unref();
      } catch {}
    }
  }
  await new Promise((done) => {
    const stop = () => {
      running.stop().finally(() => done(undefined));
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}

if (isMainModule()) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
}
