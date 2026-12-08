// Zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1–10).
// Pure TypeScript with no runtime imports so both server, CLI, and shared tests can use it.

export interface QrMatrix {
  version: number;
  size: number;
  modules: boolean[][];
}

export interface QrSvgOptions {
  margin?: number;
  moduleSize?: number;
  fg?: string;
  bg?: string;
}

export interface QrTerminalOptions {
  margin?: number;
}

interface VersionSpec {
  version: number;
  size: number;
  totalDataCodewords: number;
  ecPerBlock: number;
  /** Pairs of [blockCount, dataCodewordsPerBlock]. */
  blocks: ReadonlyArray<readonly [number, number]>;
  /** Alignment pattern center coordinates (empty for version 1). */
  alignment: readonly number[];
  /** Maximum UTF-8 byte payload in Byte mode at ECC Level M. */
  maxBytes: number;
}

/** ISO/IEC 18004 Table 7 & Table 9 (ECC Level M, Versions 1–10). */
export const QR_VERSIONS_M: readonly VersionSpec[] = [
  { version: 1, size: 21, totalDataCodewords: 16, ecPerBlock: 10, blocks: [[1, 16]], alignment: [], maxBytes: 14 },
  { version: 2, size: 25, totalDataCodewords: 28, ecPerBlock: 16, blocks: [[1, 28]], alignment: [6, 18], maxBytes: 26 },
  { version: 3, size: 29, totalDataCodewords: 44, ecPerBlock: 26, blocks: [[1, 44]], alignment: [6, 22], maxBytes: 42 },
  { version: 4, size: 33, totalDataCodewords: 64, ecPerBlock: 18, blocks: [[2, 32]], alignment: [6, 26], maxBytes: 62 },
  { version: 5, size: 37, totalDataCodewords: 86, ecPerBlock: 24, blocks: [[2, 43]], alignment: [6, 30], maxBytes: 84 },
  { version: 6, size: 41, totalDataCodewords: 108, ecPerBlock: 16, blocks: [[4, 27]], alignment: [6, 34], maxBytes: 106 },
  { version: 7, size: 45, totalDataCodewords: 124, ecPerBlock: 18, blocks: [[4, 31]], alignment: [6, 22, 38], maxBytes: 122 },
  { version: 8, size: 49, totalDataCodewords: 154, ecPerBlock: 22, blocks: [[2, 38], [2, 39]], alignment: [6, 24, 42], maxBytes: 152 },
  { version: 9, size: 53, totalDataCodewords: 182, ecPerBlock: 22, blocks: [[3, 36], [2, 37]], alignment: [6, 26, 46], maxBytes: 180 },
  { version: 10, size: 57, totalDataCodewords: 216, ecPerBlock: 26, blocks: [[4, 43], [1, 44]], alignment: [6, 28, 50], maxBytes: 213 },
];

export const QR_MAX_BYTES = QR_VERSIONS_M[QR_VERSIONS_M.length - 1]!.maxBytes;

// ---------------------------------------------------------------------------
// GF(256) arithmetic (primitive polynomial 0x11d: x^8 + x^4 + x^3 + x^2 + 1)
// ---------------------------------------------------------------------------

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

/** Generator polynomial of degree `ecCount`: prod_{i=0..ecCount-1} (x - alpha^i). */
function rsGeneratorPoly(ecCount: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j]! ^= poly[j]!;
      next[j + 1]! ^= gfMul(poly[j]!, root);
    }
    poly = next;
  }
  return poly;
}

/** Computes Reed-Solomon error correction codewords for a single block. */
function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    for (let j = 0; j < ecCount - 1; j++) rem[j] = rem[j + 1]!;
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j]! ^= gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

// ---------------------------------------------------------------------------
// Data encoding & interleaving (Byte mode, ECC Level M)
// ---------------------------------------------------------------------------

function selectVersion(byteLength: number): VersionSpec {
  for (const spec of QR_VERSIONS_M) {
    if (byteLength <= spec.maxBytes) return spec;
  }
  throw new Error(`QR payload too large (${byteLength} UTF-8 bytes; max ${QR_MAX_BYTES} for Version 10-M)`);
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const totalBits = spec.totalDataCodewords * 8;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Mode indicator: Byte mode = 0100 (4 bits).
  pushBits(0b0100, 4);
  // Character count indicator: 8 bits for versions 1–9, 16 bits for version 10+.
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  // Terminator: up to 4 zero bits.
  const terminator = Math.min(4, totalBits - bits.length);
  for (let i = 0; i < terminator; i++) bits.push(0);

  // Pad to byte boundary with zeros.
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = new Uint8Array(spec.totalDataCodewords);
  let byteIndex = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b++) val = (val << 1) | bits[i + b]!;
    codewords[byteIndex++] = val;
  }

  // Pad remaining codewords with alternating 0xEC and 0x11.
  let padToggle = 0;
  while (byteIndex < spec.totalDataCodewords) {
    codewords[byteIndex++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }
  return codewords;
}

function buildFinalCodewords(dataCodewords: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  let maxDataLen = 0;

  for (const [count, len] of spec.blocks) {
    if (len > maxDataLen) maxDataLen = len;
    for (let i = 0; i < count; i++) {
      const slice = dataCodewords.subarray(offset, offset + len);
      offset += len;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeEc(slice, spec.ecPerBlock));
    }
  }

  const totalOut = spec.totalDataCodewords + dataBlocks.length * spec.ecPerBlock;
  const out = new Uint8Array(totalOut);
  let idx = 0;

  // Interleave data codewords column by column.
  for (let col = 0; col < maxDataLen; col++) {
    for (const block of dataBlocks) {
      if (col < block.length) out[idx++] = block[col]!;
    }
  }
  // Interleave EC codewords column by column.
  for (let col = 0; col < spec.ecPerBlock; col++) {
    for (const block of ecBlocks) {
      out[idx++] = block[col]!;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Function patterns, BCH format/version info, data placement & masking
// ---------------------------------------------------------------------------

function makeGrid(size: number): boolean[][] {
  return Array.from({ length: size }, () => Array<boolean>(size).fill(false));
}

function setFunc(modules: boolean[][], isFunc: boolean[][], r: number, c: number, dark: boolean): void {
  modules[r]![c] = dark;
  isFunc[r]![c] = true;
}

function drawFinder(modules: boolean[][], isFunc: boolean[][], top: number, left: number): void {
  const size = modules.length;
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = top + dr;
      const c = left + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const inSep = dr === -1 || dr === 7 || dc === -1 || dc === 7;
      const inOuter = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      setFunc(modules, isFunc, r, c, !inSep && (inOuter || inCore));
    }
  }
}

function drawAlignment(modules: boolean[][], isFunc: boolean[][], centerR: number, centerC: number): void {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFunc(modules, isFunc, centerR + dr, centerC + dc, dist !== 1);
    }
  }
}

/** BCH(15,5) format bits for ECC Level M (00) + mask (0..7), XORed with 0x5412. */
export function computeFormatBitsM(mask: number): number {
  const data = (0b00 << 3) | (mask & 0x7);
  let rem = data << 10;
  for (let i = 4; i >= 0; i--) {
    if (rem & (1 << (i + 10))) rem ^= 0x537 << i;
  }
  return ((data << 10) | rem) ^ 0x5412;
}

/** BCH(18,6) version information bits for versions 7..10. */
export function computeVersionBits(version: number): number {
  let rem = version << 12;
  for (let i = 5; i >= 0; i--) {
    if (rem & (1 << (i + 12))) rem ^= 0x1f25 << i;
  }
  return (version << 12) | rem;
}

function drawFormatBits(modules: boolean[][], isFunc: boolean[][], mask: number): void {
  const size = modules.length;
  const bits = computeFormatBitsM(mask);
  const bit = (k: number) => ((bits >>> k) & 1) === 1;

  // Copy 1 around top-left finder (bits 14..0).
  for (let i = 0; i <= 5; i++) setFunc(modules, isFunc, 8, i, bit(14 - i));
  setFunc(modules, isFunc, 8, 7, bit(8));
  setFunc(modules, isFunc, 8, 8, bit(7));
  setFunc(modules, isFunc, 7, 8, bit(6));
  for (let i = 0; i <= 5; i++) setFunc(modules, isFunc, 5 - i, 8, bit(5 - i));

  // Copy 2 along bottom-left and top-right finders (bits 14..0).
  for (let i = 0; i <= 6; i++) setFunc(modules, isFunc, size - 1 - i, 8, bit(14 - i));
  for (let i = 0; i <= 7; i++) setFunc(modules, isFunc, 8, size - 8 + i, bit(7 - i));

  // Dark module at (4*version + 9, 8) == (size - 8, 8).
  setFunc(modules, isFunc, size - 8, 8, true);
}

function drawVersionBits(modules: boolean[][], isFunc: boolean[][], version: number): void {
  if (version < 7) return;
  const size = modules.length;
  const bits = computeVersionBits(version);
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) === 1;
    const a = Math.floor(i / 3);
    const b = size - 11 + (i % 3);
    setFunc(modules, isFunc, a, b, dark);
    setFunc(modules, isFunc, b, a, dark);
  }
}

function drawFunctionPatterns(modules: boolean[][], isFunc: boolean[][], spec: VersionSpec): void {
  const size = spec.size;
  drawFinder(modules, isFunc, 0, 0);
  drawFinder(modules, isFunc, 0, size - 7);
  drawFinder(modules, isFunc, size - 7, 0);

  // Timing patterns along row 6 and col 6.
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0;
    setFunc(modules, isFunc, 6, i, dark);
    setFunc(modules, isFunc, i, 6, dark);
  }

  // Alignment patterns (v2+), skipping positions overlapping the 3 finders.
  const pos = spec.alignment;
  for (let i = 0; i < pos.length; i++) {
    for (let j = 0; j < pos.length; j++) {
      const r = pos[i]!;
      const c = pos[j]!;
      const overlapsFinder =
        (i === 0 && j === 0) ||
        (i === 0 && j === pos.length - 1) ||
        (i === pos.length - 1 && j === 0);
      if (!overlapsFinder) drawAlignment(modules, isFunc, r, c);
    }
  }

  // Reserve format + dark module + version info areas before data placement.
  drawFormatBits(modules, isFunc, 0);
  drawVersionBits(modules, isFunc, spec.version);
}

function placeDataBits(modules: boolean[][], isFunc: boolean[][], codewords: Uint8Array): void {
  const size = modules.length;
  const totalBits = codewords.length * 8;
  let bitIdx = 0;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // Skip vertical timing column.
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFunc[r]![c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          const byte = codewords[bitIdx >>> 3]!;
          dark = ((byte >>> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx++;
        }
        modules[r]![c] = dark;
      }
    }
    upward = !upward;
  }
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function applyMask(base: boolean[][], isFunc: boolean[][], mask: number): boolean[][] {
  const size = base.length;
  const out = makeGrid(size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const v = base[r]![c]!;
      out[r]![c] = isFunc[r]![c] ? v : maskBit(mask, r, c) ? !v : v;
    }
  }
  drawFormatBits(out, isFunc, mask);
  return out;
}

const FINDER_LIKE_A = [true, false, true, true, true, false, true, false, false, false, false];
const FINDER_LIKE_B = [false, false, false, false, true, false, true, true, true, false, true];

function matchesPattern(line: readonly boolean[], start: number, pat: readonly boolean[]): boolean {
  for (let i = 0; i < pat.length; i++) {
    if (line[start + i] !== pat[i]) return false;
  }
  return true;
}

function penaltyLine(line: readonly boolean[]): number {
  let score = 0;
  let runColor = line[0]!;
  let runLen = 1;
  for (let i = 1; i < line.length; i++) {
    if (line[i] === runColor) {
      runLen++;
    } else {
      if (runLen >= 5) score += 3 + (runLen - 5);
      runColor = line[i]!;
      runLen = 1;
    }
  }
  if (runLen >= 5) score += 3 + (runLen - 5);

  for (let i = 0; i <= line.length - 11; i++) {
    if (matchesPattern(line, i, FINDER_LIKE_A) || matchesPattern(line, i, FINDER_LIKE_B)) {
      score += 40;
    }
  }
  return score;
}

function penaltyScore(modules: boolean[][]): number {
  const size = modules.length;
  let score = 0;

  // Rule 1 + Rule 3 along rows and columns.
  for (let r = 0; r < size; r++) {
    score += penaltyLine(modules[r]!);
  }
  const col = new Array<boolean>(size);
  for (let c = 0; c < size; c++) {
    for (let r = 0; r < size; r++) col[r] = modules[r]![c]!;
    score += penaltyLine(col);
  }

  // Rule 2: 2x2 blocks of identical color.
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r]![c]!;
      if (v === modules[r]![c + 1] && v === modules[r + 1]![c] && v === modules[r + 1]![c + 1]) {
        score += 3;
      }
    }
  }

  // Rule 4: balance of dark modules vs 50%.
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) if (modules[r]![c]) dark++;
  }
  const pct = (dark * 100) / (size * size);
  const k = Math.floor(Math.abs(pct - 50) / 5);
  score += k * 10;

  return score;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Encodes UTF-8 `text` as an ISO/IEC 18004 QR matrix (Byte mode, ECC Level M, Versions 1–10). */
export function encodeQrMatrix(text: string): QrMatrix {
  if (typeof text !== "string" || text.length === 0) {
    throw new Error("QR input must be a non-empty string");
  }
  const bytes = new TextEncoder().encode(text);
  const spec = selectVersion(bytes.length);
  const dataCodewords = encodeDataCodewords(bytes, spec);
  const finalCodewords = buildFinalCodewords(dataCodewords, spec);

  const base = makeGrid(spec.size);
  const isFunc = makeGrid(spec.size);
  drawFunctionPatterns(base, isFunc, spec);
  placeDataBits(base, isFunc, finalCodewords);

  let bestModules: boolean[][] | null = null;
  let bestPenalty = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyMask(base, isFunc, mask);
    const p = penaltyScore(candidate);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestModules = candidate;
    }
  }

  return {
    version: spec.version,
    size: spec.size,
    modules: bestModules!,
  };
}

const SAFE_COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,24}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\))$/;

function safeSvgColor(value: string | undefined, fallback: string): string {
  const s = value?.trim();
  return s && SAFE_COLOR_RE.test(s) ? s : fallback;
}

/** Renders `text` as a self-contained SVG QR code (single path for dark modules). */
export function renderQrSvg(text: string, opts: QrSvgOptions = {}): string {
  const { size, modules } = encodeQrMatrix(text);
  const margin = Number.isInteger(opts.margin) && (opts.margin as number) >= 0 ? (opts.margin as number) : 4;
  const moduleSize = Number.isInteger(opts.moduleSize) && (opts.moduleSize as number) >= 1 ? (opts.moduleSize as number) : 4;
  const fg = safeSvgColor(opts.fg, "#111111");
  const bg = safeSvgColor(opts.bg, "#ffffff");
  const dim = (size + margin * 2) * moduleSize;

  const parts: string[] = [];
  for (let r = 0; r < size; r++) {
    const y = (r + margin) * moduleSize;
    let c = 0;
    while (c < size) {
      if (!modules[r]![c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < size && modules[r]![c]) c++;
      const x = (start + margin) * moduleSize;
      const w = (c - start) * moduleSize;
      parts.push(`M${x} ${y}h${w}v${moduleSize}h-${w}z`);
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" role="img" aria-label="QR Code" shape-rendering="crispEdges">` +
    `<rect width="${dim}" height="${dim}" fill="${bg}"/>` +
    `<path fill="${fg}" d="${parts.join("")}"/>` +
    `</svg>`
  );
}

/** Renders `text` as a compact Unicode half-block terminal QR code (`▀`, `▄`, `█`, space). */
export function renderQrTerminal(text: string, opts: QrTerminalOptions = {}): string {
  const { size, modules } = encodeQrMatrix(text);
  const margin = Number.isInteger(opts.margin) && (opts.margin as number) >= 0 ? (opts.margin as number) : 2;
  const total = size + margin * 2;
  const at = (r: number, c: number): boolean => {
    const mr = r - margin;
    const mc = c - margin;
    if (mr < 0 || mr >= size || mc < 0 || mc >= size) return false;
    return modules[mr]![mc]!;
  };

  const lines: string[] = [];
  for (let r = 0; r < total; r += 2) {
    let line = "";
    for (let c = 0; c < total; c++) {
      const top = at(r, c);
      const bottom = r + 1 < total ? at(r + 1, c) : false;
      if (top && bottom) line += "█";
      else if (top) line += "▀";
      else if (bottom) line += "▄";
      else line += " ";
    }
    lines.push(line);
  }
  return lines.join("\n");
}
