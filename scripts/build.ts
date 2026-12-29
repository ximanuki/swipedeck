// Build (deterministic, zero runtime deps). Steps, in order:
//   1. src/client/styles/*.css (sorted by filename)        -> public/styles.css
//   2. Kid Duckie 01 icons & favicons                      -> public/icons/01-yellow-duckie-favicon-32-{light,dark}.png,
//                                                             public/favicon.ico (16+32 PNG-in-ICO),
//                                                             public/icons/apple-touch-icon.png (180x180 opaque #F4F1EA),
//                                                             public/icons/icon-{192,512}.png (transparent),
//                                                             public/icons/icon-maskable-{192,512}.png (opaque #F4F1EA),
//                                                             public/icons/badge-96.png (white silhouette, notification badge)
//   3. ASSET_VERSION = 10-hex sha256 of src/client/** (minus build-meta.ts), public/styles.css,
//      public/sfx/*.mp3, public/icons/*.png, public/favicon.ico, public/manifest.webmanifest
//   4. src/client/build-meta.ts (ASSET_VERSION), written BEFORE bundling so fx.ts / SFX URLs agree
//   5. (fx.ts imports ASSET_VERSION from ./build-meta)
//   6. src/client/main.ts -> public/dist/app.js (ESM, minified, linked sourcemap)
//      src/client/skin-init.ts -> public/skin-init.js (IIFE, minified, no sourcemap; loaded sync in <head>)
//   7. src/client/index.template.html -> public/index.html, src/client/sw.template.js -> public/sw.js
//      (__ASSET_VER__ -> ASSET_VERSION, so every ?v=<hash> and CACHE = "swipedeck-<hash>" match;
//      __FONT_HASHES__ -> each font's own content hash, so fonts survive a new ASSET_VERSION)

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import { sheetEntry } from "../src/client/sheet-entry";

const root = resolve(import.meta.dir, "..");

// ---------------------------------------------------------------------------
// Tiny PNG encoder (RGBA, 8-bit) — no runtime dependencies.
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Minimal PNG decoder (non-interlaced 8-bit RGB/RGBA or indexed) + ICO encoder.
// Zero runtime dependencies; used to derive crisp 2x 32px favicons & favicon.ico.
// ---------------------------------------------------------------------------
export function decodePngRgba(buf: Buffer): { width: number; height: number; rgba: Uint8Array } {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    throw new Error("Invalid PNG header");
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const depth = buf[24]!;
  const colorType = buf[25]!;
  if (buf[28] !== 0) throw new Error("Interlaced PNG unsupported");
  if (!(colorType === 3 ? depth <= 8 : depth === 8 && (colorType === 2 || colorType === 6))) {
    throw new Error(`Unsupported PNG depth=${depth} type=${colorType}`);
  }
  let plte: Uint8Array = Buffer.alloc(0);
  let trns: Uint8Array = Buffer.alloc(0);
  const idat: Buffer[] = [];
  for (let off = 8; off < buf.length; ) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const body = buf.subarray(off + 8, off + 8 + len);
    if (type === "PLTE") plte = body;
    else if (type === "tRNS") trns = body;
    else if (type === "IDAT") idat.push(body);
    off += len + 12;
  }
  const channels = colorType === 2 ? 3 : colorType === 3 ? 1 : 4;
  const stride = Math.ceil((width * channels * depth) / 8);
  const bpp = channels;
  const raw = inflateSync(Buffer.concat(idat));
  const lines = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? lines[y * stride + x - bpp]! : 0;
      const b = y > 0 ? lines[(y - 1) * stride + x]! : 0;
      const c = x >= bpp && y > 0 ? lines[(y - 1) * stride + x - bpp]! : 0;
      const pa = Math.abs(b - c);
      const pb = Math.abs(a - c);
      const pc = Math.abs(a + b - 2 * c);
      const pred =
        filter === 0
          ? 0
          : filter === 1
            ? a
            : filter === 2
              ? b
              : filter === 3
                ? (a + b) >> 1
                : pa <= pb && pa <= pc
                  ? a
                  : pb <= pc
                    ? b
                    : c;
      lines[y * stride + x] = (raw[y * (stride + 1) + 1 + x]! + pred) & 0xff;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (colorType === 3) {
        const idx = (lines[y * stride + ((x * depth) >> 3)]! >> (8 - depth - ((x * depth) & 7))) & ((1 << depth) - 1);
        rgba[o] = plte[idx * 3] ?? 0;
        rgba[o + 1] = plte[idx * 3 + 1] ?? 0;
        rgba[o + 2] = plte[idx * 3 + 2] ?? 0;
        rgba[o + 3] = trns[idx] ?? 255;
      } else {
        const s = y * stride + x * channels;
        rgba[o] = lines[s]!;
        rgba[o + 1] = lines[s + 1]!;
        rgba[o + 2] = lines[s + 2]!;
        rgba[o + 3] = channels === 4 ? lines[s + 3]! : 255;
      }
    }
  }
  return { width, height, rgba };
}

/** Exact integer nearest-neighbor scale for crisp pixel-art PNGs (zero soft pixels). */
export function scalePngNearest(buf: Buffer, scale: number): Buffer {
  const { width, height, rgba } = decodePngRgba(buf);
  const outW = width * scale;
  const outH = height * scale;
  const out = new Uint8Array(outW * outH * 4);
  for (let y = 0; y < outH; y++) {
    const sy = Math.floor(y / scale);
    for (let x = 0; x < outW; x++) {
      const sx = Math.floor(x / scale);
      const si = (sy * width + sx) * 4;
      const di = (y * outW + x) * 4;
      out[di] = rgba[si]!;
      out[di + 1] = rgba[si + 1]!;
      out[di + 2] = rgba[si + 2]!;
      out[di + 3] = rgba[si + 3]!;
    }
  }
  return encodePng(outW, outH, out);
}

/** Wraps one or more PNG buffers (16x16, 32x32, ...) into a standard PNG-in-ICO file. */
export function encodeIco(pngs: readonly Buffer[]): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries: Buffer[] = [];
  let offset = 6 + pngs.length * 16;
  for (const png of pngs) {
    const w = png.readUInt32BE(16);
    const h = png.readUInt32BE(20);
    const entry = Buffer.alloc(16);
    entry[0] = w >= 256 ? 0 : w;
    entry[1] = h >= 256 ? 0 : h;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += png.length;
  }
  return Buffer.concat([header, ...entries, ...pngs]);
}

// ---------------------------------------------------------------------------
// Icon artwork: Kid Duckie 01-yellow-duckie (left-facing 16x17 pixel grid).
//   - renderIcon (purpose="any", Android PWA splash): transparent background, crisp integer
//     dot scaling with >=10% transparent outer margin on all four sides.
//   - renderMaskableIcon (purpose="maskable"): opaque warm paper ground (#F4F1EA) with crisp
//     integer dot scaling strictly inside W3C's 80% safe circle (< 70%).
//   - renderAppleTouchIcon (iOS Home Screen, 180x180): opaque warm paper ground (#F4F1EA),
//     zero transparent pixels, matching icon-1024 framing (~71% width x 76% height).
//   - renderBadge (Android status bar): pure white (#FFFFFF) duck silhouette on transparent
//     ground with the eye dots cut out so the silhouette reads cleanly at 24dp.
// ---------------------------------------------------------------------------
type RGBA = readonly [number, number, number, number];
export const DUCKIE_PAPER_BG: RGBA = [0xf4, 0xf1, 0xea, 0xff];
export const DUCKIE_PALETTE: Record<string, RGBA> = {
  K: [0x24, 0x16, 0x0f, 0xff], // dark brown outline & eye
  Y: [0xff, 0xe0, 0x42, 0xff], // yellow body
  S: [0xf2, 0xad, 0x28, 0xff], // golden belly/wing shade
  O: [0xff, 0x6f, 0x2c, 0xff], // orange beak & feet
};
export const DUCKIE_GRID: readonly string[] = [
  "......K..KK.....",
  ".......KK.......",
  "....KKKKKK......",
  "...KYYYYYYK.....",
  "..KYYYYYYYYK....",
  ".KKYYKYYYYYK....",
  "KOOOYKYYYYYK....",
  "KOOOYYYYYYYK..KK",
  ".KKKYYYYYYYK.KYK",
  "...KYYYYYYK.KYYK",
  "..KYYYYYYYKKYYYK",
  ".KYYYYYYSYYYSYYK",
  ".KYYYYYYSSSSYYK.",
  "..KYYYYYYYYYYSK.",
  "...KSSSSSSSSSK..",
  "....KKOKKKOKK...",
  ".....OO..OO.....",
];
const DUCKIE_W = 16;
const DUCKIE_H = 17;

function paintDuckie(
  size: number,
  cell: number,
  ox: number,
  oy: number,
  bg: RGBA | null,
  colorForCell: (ch: string, gx: number, gy: number) => RGBA | null,
): Buffer {
  const px = new Uint8Array(size * size * 4);
  if (bg) {
    for (let i = 0; i < px.length; i += 4) {
      px[i] = bg[0];
      px[i + 1] = bg[1];
      px[i + 2] = bg[2];
      px[i + 3] = bg[3];
    }
  }
  for (let gy = 0; gy < DUCKIE_H; gy++) {
    const row = DUCKIE_GRID[gy]!;
    for (let gx = 0; gx < DUCKIE_W; gx++) {
      const ch = row[gx]!;
      if (ch === ".") continue;
      const c = colorForCell(ch, gx, gy);
      if (!c) continue;
      const x0 = ox + gx * cell;
      const y0 = oy + gy * cell;
      for (let dy = 0; dy < cell; dy++) {
        const y = y0 + dy;
        if (y < 0 || y >= size) continue;
        for (let dx = 0; dx < cell; dx++) {
          const x = x0 + dx;
          if (x < 0 || x >= size) continue;
          const i = (y * size + x) * 4;
          px[i] = c[0];
          px[i + 1] = c[1];
          px[i + 2] = c[2];
          px[i + 3] = c[3];
        }
      }
    }
  }
  return encodePng(size, size, px);
}

/** Transparent-background Kid Duckie 01 PNG (purpose: "any" / Android PWA splash). */
export function renderIcon(size: number): Buffer {
  const cell = Math.max(1, Math.floor(size / 21));
  const ox = Math.floor((size - DUCKIE_W * cell) / 2);
  const oy = Math.ceil((size - DUCKIE_H * cell) / 2);
  return paintDuckie(size, cell, ox, oy, null, (ch) => DUCKIE_PALETTE[ch] ?? null);
}

/**
 * Notification badge (Android status bar): Android keeps only the alpha channel, so the duck
 * is drawn as one crisp white silhouette on transparency with the eye cut out cleanly.
 */
export function renderBadge(size: number): Buffer {
  const cell = Math.max(1, Math.floor((size * 0.9) / DUCKIE_H));
  const ox = Math.floor((size - DUCKIE_W * cell) / 2);
  const oy = Math.floor((size - DUCKIE_H * cell) / 2);
  const white: RGBA = [255, 255, 255, 255];
  return paintDuckie(size, cell, ox, oy, null, (_ch, gx, gy) => (gx === 5 && (gy === 5 || gy === 6) ? null : white));
}

/** Opaque warm-paper (#F4F1EA) Kid Duckie 01 PNG (purpose: "maskable"). */
export function renderMaskableIcon(size: number): Buffer {
  const cell = Math.max(1, Math.floor((size * 0.65) / DUCKIE_H));
  const ox = Math.floor((size - DUCKIE_W * cell) / 2);
  const oy = Math.floor((size - DUCKIE_H * cell) / 2);
  return paintDuckie(size, cell, ox, oy, DUCKIE_PAPER_BG, (ch) => DUCKIE_PALETTE[ch] ?? null);
}

/** Opaque warm-paper (#F4F1EA) iOS Home Screen icon (180x180, zero transparent pixels, icon-1024 framing). */
export function renderAppleTouchIcon(size = 180): Buffer {
  const cell = Math.max(1, Math.floor((size * 0.76) / DUCKIE_H));
  const ox = Math.floor((size - DUCKIE_W * cell) / 2);
  const oy = Math.floor((size - DUCKIE_H * cell) / 2);
  return paintDuckie(size, cell, ox, oy, DUCKIE_PAPER_BG, (ch) => DUCKIE_PALETTE[ch] ?? null);
}

// ---------------------------------------------------------------------------
// Styles, asset version and templates
// ---------------------------------------------------------------------------
export const ASSET_PLACEHOLDER = "__ASSET_VER__";

/** Concatenates src/client/styles/*.css sorted by filename (byte-exact, no transforms). */
export function concatStyles(dir = resolve(root, "src/client/styles")): string {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".css"))
    .sort();
  return files.map((f) => readFileSync(resolve(dir, f), "utf8")).join("");
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith(".")) continue;
    const full = resolve(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/** Inputs of the content hash, as sorted absolute paths. */
export function assetHashInputs(base = root): string[] {
  const files = walk(resolve(base, "src/client")).filter((f) => !f.endsWith("/build-meta.ts"));
  files.push(resolve(base, "public/styles.css"));
  // Shared client modules, bundled libraries, self-hosted fonts and artwork
  // must invalidate the shell even when no client entrypoint changed.
  for (const dir of ["src/shared", "public/brand", "public/foley", "public/icons", "public/voice"]) {
    const full = resolve(base, dir);
    if (existsSync(full)) files.push(...walk(full));
  }
  if (existsSync(resolve(base, "bun.lock"))) files.push(resolve(base, "bun.lock"));
  const sfx = resolve(base, "public/sfx");
  if (existsSync(sfx)) for (const f of readdirSync(sfx).sort()) if (f.endsWith(".mp3")) files.push(resolve(sfx, f));
  files.push(resolve(base, "public/favicon.ico"), resolve(base, "public/manifest.webmanifest"));
  return [...new Set(files)].sort((a, b) => relative(base, a).localeCompare(relative(base, b), "en"));
}

/** Deterministic 10-hex sha256 over (relative path, bytes) of every hash input. */
export function computeAssetVersion(base = root): string {
  const h = createHash("sha256");
  for (const f of assetHashInputs(base)) {
    h.update(relative(base, f));
    h.update("\0");
    h.update(readFileSync(f));
    h.update("\0");
  }
  return h.digest("hex").slice(0, 10);
}

/** `/brand/<name>.woff2=<16 hex of its sha256>` for every font, for the worker's font cache (#568). */
export function fontHashes(base = root): string {
  const dir = resolve(base, "public/brand");
  return readdirSync(dir).filter((f) => f.endsWith(".woff2")).sort()
    .map((f) => `/brand/${f}=${createHash("sha256").update(readFileSync(resolve(dir, f))).digest("hex").slice(0, 16)}`)
    .join(" ");
}

export function buildMetaSource(version: string): string {
  return `// Auto-generated by scripts/build.ts\nexport const ASSET_VERSION = "${version}";\n`;
}

export function renderTemplate(template: string, version: string): string {
  if (template.includes("__COMMENT_ENTRY__")) template = template.replace("__COMMENT_ENTRY__", sheetEntry("comment"));
  if (template.includes("__CLARIFY_ENTRY__")) template = template.replace("__CLARIFY_ENTRY__", sheetEntry("clarify"));
  if (template.includes("__FOLEY_ASSETS__")) {
    const assets = ["foley", "voice"].flatMap((folder) => readdirSync(resolve(root, "public", folder)).sort()
      .filter((name) => /^[a-z-]+\.wav$/.test(name))
      .map((name) => "/" + folder + "/" + name + "?v=" + version));
    template = template.replace("__FOLEY_ASSETS__", JSON.stringify(assets, null, 2));
  }
  if (template.includes("__FONT_HASHES__")) template = template.replace("__FONT_HASHES__", fontHashes());
  return template.split(ASSET_PLACEHOLDER).join(version);
}

/** Writes only when the bytes differ (keeps mtimes stable for watchers). */
function writeIfChanged(path: string, data: string | Buffer): void {
  if (existsSync(path)) {
    const cur = readFileSync(path);
    if (Buffer.isBuffer(data) ? cur.equals(data) : cur.toString("utf8") === data) return;
  }
  writeFileSync(path, data);
}

if (import.meta.main) {
  const t0 = performance.now();
  // 1. styles
  const css = concatStyles();
  writeIfChanged(resolve(root, "public/styles.css"), css);
  console.log(`public/styles.css  ${Buffer.byteLength(css)} bytes`);
  // 2. icons (32px 2x favicons + favicon.ico + transparent "any" + opaque paper "maskable" + badge)
  mkdirSync(resolve(root, "public/icons"), { recursive: true });
  const fav16Light = readFileSync(resolve(root, "public/icons/01-yellow-duckie-favicon-16-light.png"));
  const fav16Dark = readFileSync(resolve(root, "public/icons/01-yellow-duckie-favicon-16-dark.png"));
  const fav32Light = scalePngNearest(fav16Light, 2);
  const fav32Dark = scalePngNearest(fav16Dark, 2);
  writeIfChanged(resolve(root, "public/icons/01-yellow-duckie-favicon-32-light.png"), fav32Light);
  console.log(`01-yellow-duckie-favicon-32-light.png  ${fav32Light.length} bytes`);
  writeIfChanged(resolve(root, "public/icons/01-yellow-duckie-favicon-32-dark.png"), fav32Dark);
  console.log(`01-yellow-duckie-favicon-32-dark.png  ${fav32Dark.length} bytes`);
  const faviconIco = encodeIco([fav16Light, fav32Light]);
  writeIfChanged(resolve(root, "public/favicon.ico"), faviconIco);
  console.log(`public/favicon.ico  ${faviconIco.length} bytes`);
  const appleTouch = renderAppleTouchIcon(180);
  writeIfChanged(resolve(root, "public/icons/apple-touch-icon.png"), appleTouch);
  console.log(`apple-touch-icon.png  ${appleTouch.length} bytes`);
  for (const size of [192, 512]) {
    const anyPng = renderIcon(size);
    writeIfChanged(resolve(root, `public/icons/icon-${size}.png`), anyPng);
    console.log(`icon-${size}.png  ${anyPng.length} bytes`);
    const maskPng = renderMaskableIcon(size);
    writeIfChanged(resolve(root, `public/icons/icon-maskable-${size}.png`), maskPng);
    console.log(`icon-maskable-${size}.png  ${maskPng.length} bytes`);
  }
  const badgePng = renderBadge(96);
  writeIfChanged(resolve(root, "public/icons/badge-96.png"), badgePng);
  console.log(`badge-96.png  ${badgePng.length} bytes`);
  // 3 + 4. content hash -> build-meta.ts (before bundling)
  const version = computeAssetVersion();
  writeIfChanged(resolve(root, "src/client/build-meta.ts"), buildMetaSource(version));
  console.log(`ASSET_VERSION ${version}`);
  // 6. bundles
  const result = await Bun.build({
    entrypoints: [resolve(root, "src/client/main.ts")],
    outdir: resolve(root, "public/dist"),
    naming: "app.js",
    target: "browser",
    format: "esm",
    minify: true,
    sourcemap: "linked",
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
  const skin = await Bun.build({
    entrypoints: [resolve(root, "src/client/skin-init.ts")],
    outdir: resolve(root, "public"),
    naming: "skin-init.js",
    target: "browser",
    format: "iife",
    minify: true,
    sourcemap: "none",
  });
  if (!skin.success) {
    for (const log of skin.logs) console.error(log);
    process.exit(1);
  }
  // 7. templates
  for (const [from, to] of [
    ["src/client/index.template.html", "public/index.html"],
    ["src/client/sw.template.js", "public/sw.js"],
  ] as const) {
    const out = renderTemplate(readFileSync(resolve(root, from), "utf8"), version);
    if (out.includes(ASSET_PLACEHOLDER)) throw new Error(`${to}: unresolved ${ASSET_PLACEHOLDER}`);
    writeIfChanged(resolve(root, to), out);
    console.log(`${to}  ${Buffer.byteLength(out)} bytes`);
  }
  for (const out of [...result.outputs, ...skin.outputs]) console.log(`${out.path.replace(root + "/", "")}  ${out.size} bytes`);
  console.log(`build ok in ${Math.round(performance.now() - t0)}ms`);
}
