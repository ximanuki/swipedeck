// Build: bundle the client + the FOUC-free skin bootstrap and (re)generate the PWA icons deterministically.
//   src/client/main.ts      -> public/dist/app.js   (ESM, minified, linked sourcemap)
//   src/client/skin-init.ts -> public/skin-init.js  (IIFE, minified, no sourcemap; loaded sync in <head>)
//   public/icons/icon-192.png, public/icons/icon-512.png

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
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
// Matches public/favicon.svg (viewBox="0 0 32 32") scaled 0.72x around center
// so every bar & dot stays comfortably inside Android's 80% maskable safe zone.
// ---------------------------------------------------------------------------
type RGB = [number, number, number];
const BG_TOP: RGB = [0x1b, 0x1b, 0x1e];
const BG_BOT: RGB = [0x11, 0x11, 0x13];
const BAR_LIGHT: RGB = [0xf0, 0xf0, 0xf0];
const SIGNAL_RED: RGB = [0xee, 0x4b, 0x3c];
const MARK_SCALE = 0.72;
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

function shade(u: number, v: number): RGB {
  const bg = lerpRGB(BG_TOP, BG_BOT, v);
  const mx = 16 + ((u - 0.5) * 32) / MARK_SCALE;
  const my = 16 + ((v - 0.5) * 32) / MARK_SCALE;

  // Top muted bar: x=4..22.5, y=5.5..10.7, rx=2.6 (opacity 0.34)
  if (sdRoundRect(mx - 13.25, my - 8.1, 9.25, 2.6, 2.6) <= 0) {
    return blendRGB(bg, BAR_LIGHT, MUTED_BAR_ALPHA);
  }
  // Middle hero bar: x=10..28, y=13.4..18.6, rx=2.6 (#F0F0F0)
  if (sdRoundRect(mx - 19.0, my - 16.0, 9.0, 2.6, 2.6) <= 0) {
    return BAR_LIGHT;
  }
  // Signal Red aperture dot: cx=6.2, cy=16, r=2.5 (#EE4B3C)
  if (Math.hypot(mx - 6.2, my - 16.0) <= 2.5) {
    return SIGNAL_RED;
  }
  // Bottom muted bar: x=4..22.5, y=21.3..26.5, rx=2.6 (opacity 0.34)
  if (sdRoundRect(mx - 13.25, my - 23.9, 9.25, 2.6, 2.6) <= 0) {
    return blendRGB(bg, BAR_LIGHT, MUTED_BAR_ALPHA);
  }
  return bg;
}

export function renderIcon(size: number, ss = 4): Buffer {
  const px = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const c = shade((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size);
          r += c[0];
          g += c[1];
          b += c[2];
        }
      }
      const n = ss * ss;
      const i = (y * size + x) * 4;
      px[i] = Math.round(r / n);
      px[i + 1] = Math.round(g / n);
      px[i + 2] = Math.round(b / n);
      px[i + 3] = 255;
    }
  }
  return encodePng(size, size, px);
}

if (import.meta.main) {
  const t0 = performance.now();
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
  mkdirSync(resolve(root, "public/icons"), { recursive: true });
  for (const size of [192, 512]) {
    const png = renderIcon(size);
    writeFileSync(resolve(root, `public/icons/icon-${size}.png`), png);
    console.log(`icon-${size}.png  ${png.length} bytes`);
  }
  for (const out of [...result.outputs, ...skin.outputs]) console.log(`${out.path.replace(root + "/", "")}  ${out.size} bytes`);
  console.log(`build ok in ${Math.round(performance.now() - t0)}ms`);
}
