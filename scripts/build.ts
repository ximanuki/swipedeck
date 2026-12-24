// Build (deterministic, zero runtime deps). Steps, in order:
//   1. src/client/styles/*.css (sorted by filename)        -> public/styles.css
//   2. PWA icons                                             -> public/icons/icon-{192,512}.png (transparent), icon-maskable-{192,512}.png (opaque),
//                                                               badge-96.png (white silhouette, notification badge)
//   3. ASSET_VERSION = 10-hex sha256 of src/client/** (minus build-meta.ts), public/styles.css,
//      public/sfx/*.mp3, public/favicon.svg, public/manifest.webmanifest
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
import { deflateSync } from "node:zlib";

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
// Icon artwork: C1 Stacked Aperture monochrome hardware identity.
// Matches public/favicon.svg (viewBox="0 0 32 32"):
//   - renderIcon (purpose="any", Android PWA splash): transparent background, 0.78x mark scale,
//     premultiplied-alpha supersampling so edges stay fringe-free on #080809 and any backdrop.
//   - renderMaskableIcon (purpose="maskable" + iOS apple-touch-icon): opaque matte graphite
//     background (#1B1B1E -> #111113) with 0.72x mark scale inside Android's 80% safe zone.
// ---------------------------------------------------------------------------
type RGB = [number, number, number];
type RGBA = [number, number, number, number];
const BG_TOP: RGB = [0x1b, 0x1b, 0x1e];
const BG_BOT: RGB = [0x11, 0x11, 0x13];
const BAR_LIGHT: RGB = [0xf0, 0xf0, 0xf0];
const SIGNAL_RED: RGB = [0xee, 0x4b, 0x3c];
const MARK_SCALE_ANY = 0.78;
const MARK_SCALE_MASKABLE = 0.72;
const MUTED_BAR_ALPHA = 0.34;

function lerpRGB(a: RGB, b: RGB, t: number): RGB {
  const k = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

function blendRGB(bg: RGB, fg: RGB, alpha: number): RGB {
  const inv = 1 - alpha;
  return [bg[0] * inv + fg[0] * alpha, bg[1] * inv + fg[1] * alpha, bg[2] * inv + fg[2] * alpha];
}

function sdRoundRect(px: number, py: number, hx: number, hy: number, r: number): number {
  const qx = Math.abs(px) - hx + r;
  const qy = Math.abs(py) - hy + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function shadeMark(u: number, v: number, scale: number): RGBA {
  const mx = 16 + ((u - 0.5) * 32) / scale;
  const my = 16 + ((v - 0.5) * 32) / scale;

  // Top muted bar: x=4..22.5, y=5.5..10.7, rx=2.6 (opacity 0.34)
  if (sdRoundRect(mx - 13.25, my - 8.1, 9.25, 2.6, 2.6) <= 0) {
    return [BAR_LIGHT[0], BAR_LIGHT[1], BAR_LIGHT[2], MUTED_BAR_ALPHA];
  }
  // Middle hero bar: x=10..28, y=13.4..18.6, rx=2.6 (#F0F0F0)
  if (sdRoundRect(mx - 19.0, my - 16.0, 9.0, 2.6, 2.6) <= 0) {
    return [BAR_LIGHT[0], BAR_LIGHT[1], BAR_LIGHT[2], 1];
  }
  // Signal Red aperture dot: cx=6.2, cy=16, r=2.5 (#EE4B3C)
  if (Math.hypot(mx - 6.2, my - 16.0) <= 2.5) {
    return [SIGNAL_RED[0], SIGNAL_RED[1], SIGNAL_RED[2], 1];
  }
  // Bottom muted bar: x=4..22.5, y=21.3..26.5, rx=2.6 (opacity 0.34)
  if (sdRoundRect(mx - 13.25, my - 23.9, 9.25, 2.6, 2.6) <= 0) {
    return [BAR_LIGHT[0], BAR_LIGHT[1], BAR_LIGHT[2], MUTED_BAR_ALPHA];
  }
  return [0, 0, 0, 0];
}

function shadeMaskable(u: number, v: number): RGB {
  const bg = lerpRGB(BG_TOP, BG_BOT, v);
  const fg = shadeMark(u, v, MARK_SCALE_MASKABLE);
  if (fg[3] <= 0) return bg;
  if (fg[3] >= 1) return [fg[0], fg[1], fg[2]];
  return blendRGB(bg, [fg[0], fg[1], fg[2]], fg[3]);
}

/** Transparent-background C1 Stacked Aperture PNG (purpose: "any" / Android PWA splash). */
export function renderIcon(size: number, ss = 4): Buffer {
  const px = new Uint8Array(size * size * 4);
  const n = ss * ss;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let pr = 0;
      let pg = 0;
      let pb = 0;
      let aSum = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const c = shadeMark((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size, MARK_SCALE_ANY);
          if (c[3] > 0) {
            pr += c[0] * c[3];
            pg += c[1] * c[3];
            pb += c[2] * c[3];
            aSum += c[3];
          }
        }
      }
      const i = (y * size + x) * 4;
      if (aSum <= 0) {
        px[i] = 0;
        px[i + 1] = 0;
        px[i + 2] = 0;
        px[i + 3] = 0;
      } else {
        px[i] = Math.round(pr / aSum);
        px[i + 1] = Math.round(pg / aSum);
        px[i + 2] = Math.round(pb / aSum);
        px[i + 3] = Math.round((aSum / n) * 255);
      }
    }
  }
  return encodePng(size, size, px);
}

const BADGE_SCALE = 0.9;

/**
 * Notification badge (Android status bar): Android keeps only the alpha channel, so the mark is
 * drawn as one white silhouette (all four shapes, full coverage) on a transparent background.
 */
export function renderBadge(size: number, ss = 4): Buffer {
  const px = new Uint8Array(size * size * 4);
  const n = ss * ss;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let hit = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          if (shadeMark((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size, BADGE_SCALE)[3] > 0) hit++;
        }
      }
      const i = (y * size + x) * 4;
      const a = Math.round((hit / n) * 255);
      px[i] = a ? 255 : 0;
      px[i + 1] = a ? 255 : 0;
      px[i + 2] = a ? 255 : 0;
      px[i + 3] = a;
    }
  }
  return encodePng(size, size, px);
}

/** Opaque matte-graphite C1 Stacked Aperture PNG (purpose: "maskable" + iOS apple-touch-icon). */
export function renderMaskableIcon(size: number, ss = 4): Buffer {
  const px = new Uint8Array(size * size * 4);
  const n = ss * ss;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const c = shadeMaskable((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size);
          r += c[0];
          g += c[1];
          b += c[2];
        }
      }
      const i = (y * size + x) * 4;
      px[i] = Math.round(r / n);
      px[i + 1] = Math.round(g / n);
      px[i + 2] = Math.round(b / n);
      px[i + 3] = 255;
    }
  }
  return encodePng(size, size, px);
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
  for (const dir of ["src/shared", "public/brand", "public/foley", "public/voice"]) {
    const full = resolve(base, dir);
    if (existsSync(full)) files.push(...walk(full));
  }
  if (existsSync(resolve(base, "bun.lock"))) files.push(resolve(base, "bun.lock"));
  const sfx = resolve(base, "public/sfx");
  if (existsSync(sfx)) for (const f of readdirSync(sfx).sort()) if (f.endsWith(".mp3")) files.push(resolve(sfx, f));
  files.push(resolve(base, "public/favicon.svg"), resolve(base, "public/manifest.webmanifest"));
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
  // 2. icons (transparent "any" + opaque matte-graphite "maskable")
  mkdirSync(resolve(root, "public/icons"), { recursive: true });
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
