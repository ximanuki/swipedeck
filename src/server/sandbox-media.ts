// Same-origin SANDBOX multimedia generator & Range-aware responder (/api/sandbox-media/:id).
// Produces deterministic visual SVGs, a real monochrome specimen PNG, a real PCM WAV chime,
// and streams public/sandbox/demo-preview.mp4 with full 200 / 206 Partial Content / 416 Range support.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { contentDispositionAttachment, downloadLengthHeader, isDownloadRequested } from "../shared/media-download";
import { parseRange, SECURITY_HEADERS } from "./security";

interface SandboxMediaSpec {
  mime: string;
  body: Uint8Array;
  filename: string;
  disposition?: string;
}

// ---------------------------------------------------------------------------
// Minimal deterministic PNG encoder (RGBA, pure Node zlib)
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function encodeRgbaPng(w: number, h: number, raw: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 6; // RGBA
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = pngChunk("IHDR", ihdr);
  const c2 = pngChunk("IDAT", deflateSync(raw));
  const c3 = pngChunk("IEND", new Uint8Array(0));
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  out.set(sig, 0);
  out.set(c1, sig.length);
  out.set(c2, sig.length + c1.length);
  out.set(c3, sig.length + c1.length + c2.length);
  return out;
}

function makeSpecimenContrastPng(): Uint8Array {
  const w = 320;
  const h = 180;
  const raw = new Uint8Array(h * (1 + w * 4));
  const bands = [242, 218, 190, 152, 108, 72, 44, 24];
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 4);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const off = row + 1 + x * 4;
      let r = 34;
      let g = 34;
      let b = 34;
      if (y >= 24 && y < 126 && x >= 24 && x < 296) {
        const bi = Math.min(bands.length - 1, Math.floor(((x - 24) / 272) * bands.length));
        const v = bands[bi]!;
        r = g = b = v;
      } else if (y >= 142 && y < 154 && x >= 24 && x < 296) {
        if (x < 36) {
          r = 238;
          g = 75;
          b = 60;
        } else {
          r = g = b = x % 16 < 10 ? 228 : 64;
        }
      }
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
      raw[off + 3] = 255;
    }
  }
  return encodeRgbaPng(w, h, raw);
}

/** Deterministic monochrome 4:5 portrait UI specimen PNG (360×450, zero external deps or personal data). */
function makeDemoScreenSpecimenPng(): Uint8Array {
  const w = 360;
  const h = 450;
  const raw = new Uint8Array(h * (1 + w * 4));
  const fill = (x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => {
    const sx = Math.max(0, Math.floor(x0));
    const sy = Math.max(0, Math.floor(y0));
    const ex = Math.min(w, Math.ceil(x1));
    const ey = Math.min(h, Math.ceil(y1));
    for (let y = sy; y < ey; y++) {
      const row = y * (1 + w * 4);
      for (let x = sx; x < ex; x++) {
        const off = row + 1 + x * 4;
        raw[off] = r;
        raw[off + 1] = g;
        raw[off + 2] = b;
        raw[off + 3] = 255;
      }
    }
  };
  const stroke = (x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => {
    fill(x0, y0, x1, y0 + 1, r, g, b);
    fill(x0, y1 - 1, x1, y1, r, g, b);
    fill(x0, y0, x0 + 1, y1, r, g, b);
    fill(x1 - 1, y0, x1, y1, r, g, b);
  };
  for (let y = 0; y < h; y++) raw[y * (1 + w * 4)] = 0;
  // Matte dark graphite studio backdrop
  fill(0, 0, w, h, 26, 26, 27);
  // Subtle editorial 24px grid rules
  for (let gx = 24; gx < w; gx += 24) fill(gx, 0, gx + 1, h, 33, 33, 35);
  for (let gy = 24; gy < h; gy += 24) fill(0, gy, w, gy + 1, 33, 33, 35);
  // Specimen viewport frame (centered architectural card)
  fill(24, 24, 336, 426, 38, 38, 40);
  stroke(24, 24, 336, 426, 74, 74, 78);
  // Top header chrome
  fill(25, 25, 335, 62, 46, 46, 48);
  fill(25, 61, 335, 62, 68, 68, 72);
  // C1 aperture micro-bars in header
  fill(40, 36, 56, 39, 130, 130, 134);
  fill(46, 42, 62, 45, 236, 236, 236);
  fill(40, 42, 44, 45, 238, 75, 60); // Surgical signal-red dot
  fill(40, 48, 56, 51, 130, 130, 134);
  // Header pill
  fill(266, 36, 320, 50, 58, 58, 62);
  // Hero typography block (aligned specimen heading + subcopy)
  fill(44, 84, 230, 96, 236, 236, 236);
  fill(44, 104, 184, 114, 200, 200, 202);
  fill(44, 126, 312, 132, 138, 138, 142);
  fill(44, 140, 294, 146, 138, 138, 142);
  fill(44, 154, 260, 160, 118, 118, 122);
  // Two comparison cards (Before / After .ed-prose spacing boxes)
  fill(44, 180, 174, 326, 30, 30, 32);
  stroke(44, 180, 174, 326, 62, 62, 66);
  fill(56, 196, 112, 204, 164, 164, 168);
  fill(56, 218, 160, 224, 98, 98, 102);
  fill(56, 234, 146, 240, 98, 98, 102);
  fill(56, 250, 162, 256, 98, 98, 102);
  fill(56, 266, 132, 272, 86, 86, 90);
  fill(56, 286, 152, 292, 86, 86, 90);

  fill(186, 180, 316, 326, 48, 48, 51);
  stroke(186, 180, 316, 326, 126, 126, 130);
  fill(198, 196, 204, 202, 238, 75, 60); // Active mark
  fill(210, 196, 272, 204, 236, 236, 236);
  fill(198, 218, 302, 224, 216, 216, 218);
  fill(198, 232, 302, 238, 204, 204, 206);
  fill(198, 246, 294, 252, 204, 204, 206);
  fill(198, 266, 302, 272, 178, 178, 182);
  fill(198, 280, 296, 286, 178, 178, 182);
  fill(198, 300, 256, 312, 234, 234, 234);

  // Lower baseline ruler + tonal swatches
  const swatches = [238, 204, 164, 122, 84, 56];
  for (let i = 0; i < swatches.length; i++) {
    const v = swatches[i]!;
    fill(44 + i * 46, 348, 44 + i * 46 + 38, 376, v, v, v);
  }
  // Bottom status bar
  fill(44, 396, 316, 408, 54, 54, 58);
  fill(44, 396, 148, 408, 224, 224, 226);

  return encodeRgbaPng(w, h, raw);
}

// ---------------------------------------------------------------------------
// Deterministic 16-bit PCM WAV chime (~2.0 s, 22050 Hz mono, pleasant soft triad)
// ---------------------------------------------------------------------------
export function generateDemoWav(durationSec = 2.0, sampleRate = 22050): Uint8Array {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataBytes = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);

  const notes = [
    { start: 0.0, freq: 523.25 }, // C5
    { start: 0.28, freq: 659.25 }, // E5
    { start: 0.56, freq: 783.99 }, // G5
    { start: 0.92, freq: 1046.5 }, // C6
  ];
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    let acc = 0;
    for (const n of notes) {
      if (t < n.start) continue;
      const dt = t - n.start;
      const attack = Math.min(1, dt / 0.015);
      const decay = Math.exp(-dt * 3.4);
      acc += Math.sin(2 * Math.PI * n.freq * dt) * attack * decay * 0.24;
    }
    const clamped = Math.max(-1, Math.min(1, acc));
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }
  return new Uint8Array(buf);
}

const SPECIMEN_GRID_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">
  <rect width="640" height="360" fill="#222222"/>
  <rect x="24" y="24" width="592" height="312" rx="10" fill="#2B2B2B" stroke="#464646" stroke-width="1.5"/>
  <text x="48" y="64" fill="#A8A8A8" font-family="ui-monospace, Menlo, monospace" font-size="13" letter-spacing="1.4">SPECIMEN 02 · EDITORIAL GRID COMPARISON</text>
  <rect x="48" y="86" width="260" height="222" rx="6" fill="#232323" stroke="#3E3E3E"/>
  <text x="66" y="114" fill="#BDBDBD" font-family="sans-serif" font-size="12" font-weight="700">BEFORE · 標準本文</text>
  <rect x="66" y="132" width="212" height="10" rx="2" fill="#555555"/>
  <rect x="66" y="154" width="224" height="10" rx="2" fill="#555555"/>
  <rect x="66" y="176" width="176" height="10" rx="2" fill="#555555"/>
  <rect x="66" y="206" width="218" height="10" rx="2" fill="#474747"/>
  <rect x="66" y="228" width="194" height="10" rx="2" fill="#474747"/>
  <rect x="332" y="86" width="260" height="222" rx="6" fill="#323232" stroke="#6E6E6E" stroke-width="1.5"/>
  <circle cx="354" cy="110" r="4" fill="#EE4B3C"/>
  <text x="366" y="114" fill="#F4F4F4" font-family="sans-serif" font-size="12" font-weight="700">AFTER · .ed-prose 揃え</text>
  <rect x="350" y="132" width="224" height="10" rx="2" fill="#E8E8E8"/>
  <rect x="350" y="152" width="224" height="10" rx="2" fill="#D4D4D4"/>
  <rect x="350" y="172" width="204" height="10" rx="2" fill="#D4D4D4"/>
  <rect x="350" y="202" width="224" height="10" rx="2" fill="#BDBDBD"/>
  <rect x="350" y="222" width="216" height="10" rx="2" fill="#BDBDBD"/>
  <rect x="350" y="256" width="112" height="24" rx="12" fill="#F2F2F2"/>
  <text x="372" y="272" fill="#141414" font-family="ui-monospace, Menlo, monospace" font-size="11" font-weight="700">4 AREAS MATCH</text>
</svg>`;

const SPECIMEN_KERNING_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">
  <rect width="640" height="360" fill="#1D1D1B"/>
  <rect x="24" y="24" width="592" height="312" rx="8" fill="#252523" stroke="#434340" stroke-width="1.5"/>
  <text x="48" y="64" fill="#A4A49F" font-family="ui-monospace, Menlo, monospace" font-size="13" letter-spacing="1.4">SPECIMEN 03 · OPTICAL KERNING RHYTHM</text>
  <line x1="48" y1="84" x2="592" y2="84" stroke="#3D3D3A"/>
  <g fill="#EBEBE7">
    <rect x="56" y="196" width="24" height="92" rx="2" opacity="0.55"/>
    <rect x="96" y="156" width="24" height="132" rx="2" opacity="0.72"/>
    <rect x="136" y="128" width="24" height="160" rx="2" opacity="0.92"/>
    <rect x="176" y="168" width="24" height="120" rx="2" opacity="0.65"/>
    <rect x="216" y="140" width="24" height="148" rx="2" opacity="0.86"/>
    <rect x="256" y="182" width="24" height="106" rx="2" opacity="0.58"/>
    <rect x="296" y="120" width="24" height="168" rx="2"/>
    <rect x="336" y="152" width="24" height="136" rx="2" opacity="0.78"/>
    <rect x="376" y="132" width="24" height="156" rx="2" opacity="0.90"/>
    <rect x="416" y="174" width="24" height="114" rx="2" opacity="0.64"/>
    <rect x="456" y="144" width="24" height="144" rx="2" opacity="0.82"/>
    <rect x="496" y="164" width="24" height="124" rx="2" opacity="0.72"/>
    <rect x="536" y="190" width="24" height="98" rx="2" opacity="0.55"/>
  </g>
  <line x1="48" y1="288" x2="592" y2="288" stroke="#6E6E69" stroke-width="1.5"/>
  <circle cx="308" cy="108" r="4.5" fill="#EE4B3C"/>
  <text x="48" y="314" fill="#C3C3BE" font-family="ui-monospace, Menlo, monospace" font-size="11">palt + optical pair table · delta variance -38% · zero orphan line breaks</text>
</svg>`;

const DEMO_RELEASE_NOTES_MD = [
  "# Release Review Checklist",
  "",
  "- Bot reply left bubbles: multi-image thumbnails + PDF & Markdown chips",
  "- Tap any image for fullscreen lightbox; tap PDF for page viewer",
  "- Zero raw filesystem paths in DOM or API responses",
  "- Strict path realpath + denylist + magic-byte boundary",
  "",
].join("\n");

function pdfEscape(s: string): string {
  return s.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

/** Deterministic 2-page A4 vector PDF for offline demo mode (zero PII, zero external binaries). */
function makeDemoSpecPdf(): Uint8Array {
  const txt = (font: "F1" | "F2", size: number, x: number, y: number, r: number, g: number, b: number, text: string) =>
    `${r} ${g} ${b} rg BT /${font} ${size} Tf ${x} ${y} Td (${pdfEscape(text)}) Tj ET`;
  const rect = (x: number, y: number, w: number, h: number, r: number, g: number, b: number) =>
    `${r} ${g} ${b} rg ${x} ${y} ${w} ${h} re f`;
  const makePage = (num: number, title: string, sub: string, bg: [number, number, number]) =>
    [
      rect(0, 0, 595, 842, 0.97, 0.975, 0.985),
      rect(0, 710, 595, 132, bg[0], bg[1], bg[2]),
      txt("F2", 24, 44, 776, 1, 1, 1, title),
      txt("F1", 12, 44, 746, 0.88, 0.92, 0.98, sub),
      rect(44, 468, 507, 198, 1, 1, 1),
      txt("F2", 15, 64, 622, 0.12, 0.14, 0.18, `Section 0${num}: Bot Reply Attachment Spec`),
      txt("F1", 12, 64, 586, 0.28, 0.31, 0.36, "- Left bubble thumbnails align cleanly with bot reply copy"),
      txt("F1", 12, 64, 560, 0.28, 0.31, 0.36, "- Fullscreen lightbox & PDF page navigation work seamlessly"),
      txt("F1", 12, 64, 534, 0.28, 0.31, 0.36, "- Realpath containment + magic bytes + nosniff + sandbox CSP"),
      txt("F2", 11, 474, 48, bg[0], bg[1], bg[2], `PAGE 0${num} / 02`),
    ].join("\n");

  const streams = [
    makePage(1, "Bot Reply Media Spec", "Page 1 of 2  |  Thumbnails & PDF Chip", [0.12, 0.24, 0.42]),
    makePage(2, "Security & Theme Audit", "Page 2 of 2  |  15 Themes & WCAG AA", [0.10, 0.28, 0.26]),
  ];
  const objects: string[] = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 7 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 8 0 R >>\nendobj\n",
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    "6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n",
  ];
  streams.forEach((content, idx) => {
    objects.push(`${7 + idx} 0 obj\n<< /Length ${Buffer.byteLength(content, "utf8")} >>\nstream\n${content}\nendstream\nendobj\n`);
  });

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "binary")];
  const offsets: number[] = [0];
  let offset = chunks[0]!.byteLength;
  for (const obj of objects) {
    offsets.push(offset);
    const buf = Buffer.from(obj, "utf8");
    chunks.push(buf);
    offset += buf.byteLength;
  }
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, "utf8"));
  return new Uint8Array(Buffer.concat(chunks));
}

/** Deterministic A4 specimen PNG page for offline demo PDF viewer (no external Poppler/GS required). */
function makeDemoSpecPdfPagePng(page: number, variant: "thumb" | "full"): Uint8Array {
  const w = variant === "thumb" ? 212 : 595;
  const h = variant === "thumb" ? 300 : 842;
  const sx = w / 595;
  const sy = h / 842;
  const raw = new Uint8Array(h * (1 + w * 4));
  for (let y = 0; y < h; y++) raw[y * (1 + w * 4)] = 0;
  const fill = (x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => {
    const ix0 = Math.max(0, Math.floor(x0 * sx));
    const iy0 = Math.max(0, Math.floor(y0 * sy));
    const ix1 = Math.min(w, Math.ceil(x1 * sx));
    const iy1 = Math.min(h, Math.ceil(y1 * sy));
    for (let y = iy0; y < iy1; y++) {
      const row = y * (1 + w * 4);
      for (let x = ix0; x < ix1; x++) {
        const off = row + 1 + x * 4;
        raw[off] = r;
        raw[off + 1] = g;
        raw[off + 2] = b;
        raw[off + 3] = 255;
      }
    }
  };
  const headerColor: [number, number, number] = page === 1 ? [32, 62, 108] : [26, 74, 68];
  const accentBar: [number, number, number] = page === 1 ? [58, 104, 168] : [46, 122, 110];
  // Paper background
  fill(0, 0, 595, 842, 248, 249, 251);
  // Header banner
  fill(0, 0, 595, 134, headerColor[0], headerColor[1], headerColor[2]);
  fill(44, 44, 290, 62, 244, 247, 252);
  fill(44, 78, 210, 90, 198, 214, 236);
  // Main white sheet card
  fill(40, 166, 555, 420, 255, 255, 255);
  fill(40, 166, 555, 170, accentBar[0], accentBar[1], accentBar[2]);
  // Section heading & structured text bars
  fill(64, 198, 300, 214, 30, 36, 46);
  fill(64, 236, 490, 246, 120, 128, 140);
  fill(64, 260, 460, 270, 120, 128, 140);
  fill(64, 284, 476, 294, 120, 128, 140);
  fill(64, 320, 440, 330, 152, 160, 172);
  fill(64, 344, 412, 354, 152, 160, 172);
  fill(64, 368, 360, 378, 152, 160, 172);
  // Lower diagram / metric panels
  fill(40, 448, 286, 720, 255, 255, 255);
  fill(308, 448, 555, 720, 255, 255, 255);
  fill(62, 474, 180, 488, 42, 48, 58);
  fill(330, 474, 456, 488, 42, 48, 58);
  const bars = page === 1 ? [110, 152, 188, 134, 170] : [164, 128, 178, 194, 148];
  for (let i = 0; i < bars.length; i++) {
    const bh = bars[i]!;
    fill(66 + i * 38, 692 - bh, 92 + i * 38, 692, accentBar[0], accentBar[1], accentBar[2]);
  }
  for (let row = 0; row < 5; row++) {
    const y = 516 + row * 36;
    fill(330, y, 526, y + 12, 224, 230, 238);
    fill(330, y, 390 + ((row * 29 + page * 17) % 120), y + 12, headerColor[0], headerColor[1], headerColor[2]);
  }
  // Footer page indicator bar
  fill(40, 774, 555, 776, 214, 219, 226);
  fill(44, 792, 160, 804, 142, 150, 162);
  fill(464, 792, 550, 804, headerColor[0], headerColor[1], headerColor[2]);
  return encodeRgbaPng(w, h, raw);
}

const cache = new Map<string, SandboxMediaSpec>();

export function resolveSandboxMedia(id: string, publicDir: string): SandboxMediaSpec | null {
  const clean = id.replace(/\.[^.]+$/, "");
  const hit = cache.get(clean);
  if (hit) return hit;

  let spec: SandboxMediaSpec | null = null;
  if (clean === "demo-screen-specimen") {
    spec = { mime: "image/png", filename: "demo-screen-specimen.png", body: makeDemoScreenSpecimenPng() };
  } else if (clean === "specimen-grid") {
    spec = { mime: "image/svg+xml", filename: "specimen-grid.svg", body: new TextEncoder().encode(SPECIMEN_GRID_SVG) };
  } else if (clean === "specimen-kerning") {
    spec = { mime: "image/svg+xml", filename: "specimen-kerning.svg", body: new TextEncoder().encode(SPECIMEN_KERNING_SVG) };
  } else if (clean === "specimen-contrast") {
    spec = { mime: "image/png", filename: "specimen-contrast.png", body: makeSpecimenContrastPng() };
  } else if (clean === "demo-spec-pdf") {
    spec = { mime: "application/pdf", filename: "layout-review-spec.pdf", body: makeDemoSpecPdf() };
  } else if (clean === "demo-release-notes") {
    spec = {
      mime: "text/plain; charset=utf-8",
      filename: "release-checklist.md",
      body: new TextEncoder().encode(DEMO_RELEASE_NOTES_MD),
      disposition: 'attachment; filename="release-checklist.md"',
    };
  } else if (clean === "demo-audio") {
    spec = { mime: "audio/wav", filename: "voice-brief.wav", body: generateDemoWav(2.0, 22050) };
  } else if (clean === "demo-video") {
    try {
      const buf = readFileSync(join(publicDir, "sandbox", "demo-preview.mp4"));
      spec = { mime: "video/mp4", filename: "demo-preview.mp4", body: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) };
    } catch {
      return null;
    }
  }
  if (spec) cache.set(clean, spec);
  return spec;
}

export function serveSandboxMedia(id: string, req: Request, publicDir: string): Response {
  const isHead = req.method.toUpperCase() === "HEAD";
  const url = new URL(req.url);

  if (id === "demo-spec-pdf/pdf") {
    const body = JSON.stringify({
      ok: true,
      pages: 2,
      totalPages: 2,
      truncated: false,
      renderer: "poppler",
      aspect: 595 / 842,
    });
    const headers: Record<string, string> = {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "Content-Length": String(Buffer.byteLength(body)),
      ...SECURITY_HEADERS,
    };
    return new Response(isHead ? null : body, { status: 200, headers });
  }

  const pdfPageMatch = /^demo-spec-pdf\/pdf\/page\/([12])$/.exec(id);
  if (pdfPageMatch) {
    const pageNum = Number(pdfPageMatch[1]!);
    const variant = url.searchParams.get("thumb") === "1" ? "thumb" : "full";
    const cacheKey = `demo-spec-pdf-p${pageNum}-${variant}`;
    let spec = cache.get(cacheKey);
    if (!spec) {
      spec = { mime: "image/png", filename: `demo-spec-page-${pageNum}.png`, body: makeDemoSpecPdfPagePng(pageNum, variant) };
      cache.set(cacheKey, spec);
    }
    const headers: Record<string, string> = {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=300",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Disposition": "inline",
      "Content-Length": String(spec.body.byteLength),
      ...SECURITY_HEADERS,
    };
    return new Response(isHead ? null : Buffer.from(spec.body), { status: 200, headers });
  }

  if (!/^[a-z0-9._-]+$/i.test(id)) {
    return new Response(JSON.stringify({ ok: false, code: "not_found", error: "unknown sandbox media id" }), {
      status: 404,
      headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS },
    });
  }
  const spec = resolveSandboxMedia(id, publicDir);
  if (!spec) {
    return new Response(JSON.stringify({ ok: false, code: "not_found", error: "unknown sandbox media id" }), {
      status: 404,
      headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS },
    });
  }
  const size = spec.body.byteLength;
  const isPdf = spec.mime === "application/pdf";
  const isText = spec.mime.startsWith("text/plain");
  const download = isDownloadRequested(url);
  const headers: Record<string, string> = {
    "Content-Type": spec.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=300",
    "Content-Disposition": download ? contentDispositionAttachment(spec.filename, spec.mime) : (spec.disposition ?? "inline"),
    ...(spec.mime === "image/svg+xml"
      ? { "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox" }
      : isPdf
        ? { "Content-Security-Policy": "default-src 'none'; object-src 'self'; frame-ancestors 'none'" }
        : isText
          ? { "Content-Security-Policy": "default-src 'none'; sandbox" }
          : { "Content-Security-Policy": "default-src 'none'; sandbox" }),
    ...SECURITY_HEADERS,
  };
  const range = parseRange(req.headers.get("range"), size);
  if (range === "unsatisfiable") {
    return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
  }
  if (range) {
    const slice = Buffer.from(spec.body.subarray(range.start, range.end + 1));
    return new Response(isHead ? null : slice, {
      status: 206,
      headers: {
        ...headers,
        "Content-Range": `bytes ${range.start}-${range.end}/${size}`,
        "Content-Length": String(slice.byteLength),
      },
    });
  }
  return new Response(isHead ? null : Buffer.from(spec.body), {
    status: 200,
    headers: { ...headers, "Content-Length": String(size), ...downloadLengthHeader(download, size) },
  });
}
