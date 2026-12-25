// Reads the pixels of a screenshot, for the checks that compare what is really drawn.

import { inflateSync } from "node:zlib";

export interface Pixels { w: number; h: number; at: (x: number, y: number) => number; data: Uint8Array }
/** A PNG screenshot (8-bit RGB or RGBA) as raw pixels. */
export function decode(png: Buffer): Pixels {
  let off = 8, w = 0, h = 0, bpp = 4;
  const parts: Buffer[] = [];
  while (off + 8 <= png.length) {
    const len = png.readUInt32BE(off), type = png.toString("ascii", off + 4, off + 8), data = png.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") [w, h, bpp] = [data.readUInt32BE(0), data.readUInt32BE(4), data[9] === 2 ? 3 : 4];
    else if (type === "IDAT") parts.push(data);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(parts)), stride = w * bpp, data = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)]!;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? data[y * stride + x - bpp]! : 0, b = y ? data[(y - 1) * stride + x]! : 0, c = x >= bpp && y ? data[(y - 1) * stride + x - bpp]! : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const add = filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : filter === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0;
      data[y * stride + x] = raw[y * (stride + 1) + 1 + x]! + add;
    }
  }
  return { w, h, data, at: (x, y) => (y * w + x) * bpp };
}

/** Whether a pixel changed enough to be seen (not only by a rounding of its colour). */
export function differs(a: Pixels, b: Pixels, x: number, y: number): boolean {
  const i = a.at(x, y);
  return Math.abs(a.data[i]! - b.data[i]!) + Math.abs(a.data[i + 1]! - b.data[i + 1]!) + Math.abs(a.data[i + 2]! - b.data[i + 2]!) > 24;
}
