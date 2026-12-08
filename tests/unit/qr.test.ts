// Unit tests for zero-dependency ISO/IEC 18004 QR encoder, GET /api/connect-qr, and `swipedeck qr`.
import { describe, expect, test } from "bun:test";
import { runQr, sanitizeQrOrigin } from "../../src/cli";
import { createApp } from "../../src/server/index";
import {
  computeFormatBitsM,
  computeVersionBits,
  encodeQrMatrix,
  QR_MAX_BYTES,
  QR_VERSIONS_M,
  renderQrSvg,
  renderQrTerminal,
} from "../../src/shared/qr";

// Independent GF(256) verifier (primitive poly 0x11d) to mathematically verify RS syndromes and decode bytes.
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
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

/** Evaluates codeword polynomial at alpha^k; valid RS codewords have syndrome 0 for k = 0..ecCount-1. */
function verifyRsSyndromes(block: Uint8Array, ecCount: number): boolean {
  for (let k = 0; k < ecCount; k++) {
    const root = GF_EXP[k]!;
    let sum = 0;
    for (let i = 0; i < block.length; i++) {
      sum = gfMul(sum, root) ^ block[i]!;
    }
    if (sum !== 0) return false;
  }
  return true;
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

/** Independent ISO/IEC 18004 verifier: extracts format, version, unmasks, checks RS syndromes, and decodes UTF-8 bytes. */
function decodeAndVerifyQr(modules: boolean[][]): { version: number; mask: number; text: string } {
  const size = modules.length;
  const version = (size - 21) / 4 + 1;
  const spec = QR_VERSIONS_M[version - 1]!;

  // Read Format Copy 1 & Copy 2 and verify exact equality + valid BCH(15,5) for ECC M.
  let fmt1 = 0;
  for (let i = 0; i <= 5; i++) fmt1 = (fmt1 << 1) | (modules[8]![i] ? 1 : 0);
  fmt1 = (fmt1 << 1) | (modules[8]![7] ? 1 : 0);
  fmt1 = (fmt1 << 1) | (modules[8]![8] ? 1 : 0);
  fmt1 = (fmt1 << 1) | (modules[7]![8] ? 1 : 0);
  for (let i = 5; i >= 0; i--) fmt1 = (fmt1 << 1) | (modules[i]![8] ? 1 : 0);

  let fmt2 = 0;
  for (let i = 0; i <= 6; i++) fmt2 = (fmt2 << 1) | (modules[size - 1 - i]![8] ? 1 : 0);
  for (let i = 0; i <= 7; i++) fmt2 = (fmt2 << 1) | (modules[8]![size - 8 + i] ? 1 : 0);

  expect(fmt1).toBe(fmt2);
  const unmaskedFmt = fmt1 ^ 0x5412;
  const eccBits = (unmaskedFmt >>> 13) & 0x3;
  const mask = (unmaskedFmt >>> 10) & 0x7;
  expect(eccBits).toBe(0b00); // ECC Level M
  expect(fmt1).toBe(computeFormatBitsM(mask));

  // Verify Version Info blocks for v7..10.
  if (version >= 7) {
    let verTR = 0;
    let verBL = 0;
    for (let i = 0; i < 18; i++) {
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      if (modules[a]![b]) verTR |= 1 << i;
      if (modules[b]![a]) verBL |= 1 << i;
    }
    expect(verTR).toBe(verBL);
    expect(verTR).toBe(computeVersionBits(version));
  }

  // Mark function areas independently to extract data+EC bits.
  const isFunc = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const markRect = (r0: number, c0: number, h: number, w: number) => {
    for (let r = r0; r < r0 + h; r++) {
      for (let c = c0; c < c0 + w; c++) {
        if (r >= 0 && r < size && c >= 0 && c < size) isFunc[r]![c] = true;
      }
    }
  };
  markRect(0, 0, 9, 9); // top-left finder + sep + format
  markRect(0, size - 8, 9, 8); // top-right finder + sep + format
  markRect(size - 8, 0, 8, 9); // bottom-left finder + sep + format + dark module
  for (let i = 0; i < size; i++) {
    isFunc[6]![i] = true;
    isFunc[i]![6] = true;
  }
  for (let i = 0; i < spec.alignment.length; i++) {
    for (let j = 0; j < spec.alignment.length; j++) {
      const overlaps =
        (i === 0 && j === 0) ||
        (i === 0 && j === spec.alignment.length - 1) ||
        (i === spec.alignment.length - 1 && j === 0);
      if (!overlaps) markRect(spec.alignment[i]! - 2, spec.alignment[j]! - 2, 5, 5);
    }
  }
  if (version >= 7) {
    markRect(0, size - 11, 6, 3);
    markRect(size - 11, 0, 3, 6);
  }

  // Read unmasked zig-zag bitstream.
  const bits: number[] = [];
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFunc[r]![c]) continue;
        const raw = modules[r]![c]!;
        const unmasked = maskBit(mask, r, c) ? !raw : raw;
        bits.push(unmasked ? 1 : 0);
      }
    }
    upward = !upward;
  }

  const totalBlocks = spec.blocks.reduce((sum, [cnt]) => sum + cnt, 0);
  const totalCodewords = spec.totalDataCodewords + totalBlocks * spec.ecPerBlock;
  const codewords = new Uint8Array(totalCodewords);
  for (let i = 0; i < totalCodewords; i++) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b]!;
    codewords[i] = v;
  }

  // De-interleave blocks and check RS syndromes for every block.
  const blockLengths: number[] = [];
  for (const [cnt, len] of spec.blocks) {
    for (let i = 0; i < cnt; i++) blockLengths.push(len);
  }
  const dataBlocks = blockLengths.map((len) => new Uint8Array(len));
  const ecBlocks = blockLengths.map(() => new Uint8Array(spec.ecPerBlock));
  const maxLen = Math.max(...blockLengths);
  let pos = 0;
  for (let col = 0; col < maxLen; col++) {
    for (let b = 0; b < dataBlocks.length; b++) {
      if (col < dataBlocks[b]!.length) dataBlocks[b]![col] = codewords[pos++]!;
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col++) {
    for (let b = 0; b < ecBlocks.length; b++) {
      ecBlocks[b]![col] = codewords[pos++]!;
    }
  }
  for (let b = 0; b < dataBlocks.length; b++) {
    const combined = new Uint8Array(dataBlocks[b]!.length + spec.ecPerBlock);
    combined.set(dataBlocks[b]!, 0);
    combined.set(ecBlocks[b]!, dataBlocks[b]!.length);
    expect(verifyRsSyndromes(combined, spec.ecPerBlock)).toBe(true);
  }

  // Concatenate data codewords and decode Byte mode payload.
  const dataBits: number[] = [];
  for (const blk of dataBlocks) {
    for (const byte of blk) {
      for (let i = 7; i >= 0; i--) dataBits.push((byte >>> i) & 1);
    }
  }
  let cursor = 0;
  const readBits = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | dataBits[cursor++]!;
    return v;
  };
  expect(readBits(4)).toBe(0b0100); // Byte mode
  const countBits = version <= 9 ? 8 : 16;
  const len = readBits(countBits);
  const outBytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) outBytes[i] = readBits(8);
  return { version, mask, text: new TextDecoder().decode(outBytes) };
}

function assertFinderAt(modules: boolean[][], top: number, left: number): void {
  for (let dr = 0; dr < 7; dr++) {
    for (let dc = 0; dc < 7; dc++) {
      const expected = dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
      expect(modules[top + dr]![left + dc]).toBe(expected);
    }
  }
}

describe("ISO/IEC 18004 QR encoder (src/shared/qr.ts)", () => {
  test("encodes Versions 1 through 10 with exact matrix dimensions, finders, timing, dark module, RS syndromes and UTF-8 round-trip", () => {
    const samples: Array<{ version: number; text: string }> = [
      { version: 1, text: "http://a.io" }, // 11 bytes -> v1
      { version: 2, text: "http://127.0.0.1:4177" }, // 21 bytes -> v2
      { version: 3, text: "https://swipedeck.example.com:8443" }, // 34 bytes -> v3
      { version: 4, text: "https://deck.example.com/" + "a".repeat(30) }, // 55 bytes -> v4 (2 blocks)
      { version: 5, text: "https://deck.example.com/" + "b".repeat(55) }, // 80 bytes -> v5 (2 blocks)
      { version: 6, text: "https://deck.example.com/" + "c".repeat(75) }, // 100 bytes -> v6 (4 blocks)
      { version: 7, text: "https://deck.example.com/" + "d".repeat(95) }, // 120 bytes -> v7 (version info + 4 blocks)
      { version: 8, text: "https://deck.example.com/" + "e".repeat(120) }, // 145 bytes -> v8 (mixed 38/39 blocks)
      { version: 9, text: "https://deck.example.com/" + "f".repeat(150) }, // 175 bytes -> v9 (mixed 36/37 blocks)
      { version: 10, text: "https://deck.example.com/" + "g".repeat(188) }, // 213 bytes -> v10 (16-bit count + mixed 43/44)
    ];

    for (const s of samples) {
      const qr = encodeQrMatrix(s.text);
      const expectedSize = 21 + 4 * (s.version - 1);
      expect(qr.version).toBe(s.version);
      expect(qr.size).toBe(expectedSize);
      expect(qr.modules).toHaveLength(expectedSize);
      expect(qr.modules.every((row) => row.length === expectedSize)).toBe(true);

      // 3 corner finders
      assertFinderAt(qr.modules, 0, 0);
      assertFinderAt(qr.modules, 0, expectedSize - 7);
      assertFinderAt(qr.modules, expectedSize - 7, 0);

      // Timing patterns
      for (let i = 8; i < expectedSize - 8; i++) {
        expect(qr.modules[6]![i]).toBe(i % 2 === 0);
        expect(qr.modules[i]![6]).toBe(i % 2 === 0);
      }

      // Dark module
      expect(qr.modules[expectedSize - 8]![8]).toBe(true);

      // Independent full RS + format + version + byte-mode decode verification
      const decoded = decodeAndVerifyQr(qr.modules);
      expect(decoded.version).toBe(s.version);
      expect(decoded.text).toBe(s.text);
    }
  });

  test("round-trips multi-byte UTF-8 text accurately", () => {
    const text = "https://example.com/確認テスト";
    const qr = encodeQrMatrix(text);
    expect(decodeAndVerifyQr(qr.modules).text).toBe(text);
  });

  test("rejects empty input and payloads exceeding Version 10-M capacity", () => {
    expect(() => encodeQrMatrix("")).toThrow(/non-empty/);
    expect(() => encodeQrMatrix("x".repeat(QR_MAX_BYTES + 1))).toThrow(/too large/);
    // Multi-byte UTF-8 overflow (72 x 3 bytes = 216 > 213)
    expect(() => encodeQrMatrix("あ".repeat(72))).toThrow(/too large/);
  });

  test("renderQrSvg and renderQrTerminal are deterministic and safe", () => {
    const url = "http://127.0.0.1:4177";
    const svg1 = renderQrSvg(url);
    const svg2 = renderQrSvg(url);
    expect(svg1).toBe(svg2);
    expect(svg1).toStartWith('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(svg1).toContain('<path fill="#111111" d="M');

    // Malicious color string falls back cleanly
    const safeSvg = renderQrSvg(url, { fg: '" onclick="alert(1)', bg: "javascript:bad" });
    expect(safeSvg).not.toContain("onclick");
    expect(safeSvg).toContain('fill="#111111"');
    expect(safeSvg).toContain('fill="#ffffff"');

    const term1 = renderQrTerminal(url);
    const term2 = renderQrTerminal(url);
    expect(term1).toBe(term2);
    expect(/^[█▀▄ \n]+$/.test(term1)).toBe(true);
    // Version 2 = 25 modules + 2*2 margin = 29 rows -> ceil(29/2) = 15 lines
    expect(term1.split("\n")).toHaveLength(15);
  });
});

describe("GET /api/connect-qr & swipedeck qr CLI", () => {
  test("derives canonical origin, strips path/query/hash, rejects disallowed hosts & credentials", async () => {
    const app = createApp({
      demoMode: true,
      allowedHosts: new Set(["localhost", "127.0.0.1", "deck.example.com"]),
    });

    // Guard blocks bad Host
    const badHost = await app.fetch(new Request("http://evil.example:4177/api/connect-qr", { headers: { host: "evil.example:4177" } }));
    expect(badHost.status).toBe(403);

    // Default origin from Host + X-Forwarded-Proto
    const defRes = await app.fetch(
      new Request("http://deck.example.com/api/connect-qr", {
        headers: { host: "deck.example.com", "x-forwarded-proto": "https" },
      }),
    );
    expect(defRes.status).toBe(200);
    expect(defRes.headers.get("cache-control")).toBe("no-store");
    const defJson = (await defRes.json()) as { ok: boolean; url: string; svg: string; note: string };
    expect(defJson.ok).toBe(true);
    expect(defJson.url).toBe("https://deck.example.com");
    expect(defJson.svg).toStartWith('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(defJson.note).toBe("URL only — never contains tokens or credentials");

    // ?url strips path, query, and hash
    const stripRes = await app.fetch(
      new Request(
        `http://127.0.0.1:4177/api/connect-qr?url=${encodeURIComponent("https://deck.example.com:8443/inbox?token=TOPSECRET#frag")}`,
        { headers: { host: "127.0.0.1:4177" } },
      ),
    );
    expect(stripRes.status).toBe(200);
    const stripJson = (await stripRes.json()) as { url: string; svg: string };
    expect(stripJson.url).toBe("https://deck.example.com:8443");
    expect(JSON.stringify(stripJson)).not.toContain("TOPSECRET");

    // Rejected inputs -> 400 bad_url
    for (const bad of [
      "javascript:alert(1)",
      "ftp://localhost:4177",
      "http://user:pass@localhost:4177",
      "https://evil.example:4177",
      "not-a-url",
      "",
    ]) {
      const r = await app.fetch(
        new Request(`http://127.0.0.1:4177/api/connect-qr?url=${encodeURIComponent(bad)}`, {
          headers: { host: "127.0.0.1:4177" },
        }),
      );
      expect(r.status).toBe(400);
      const j = (await r.json()) as { ok: boolean; code: string };
      expect(j.ok).toBe(false);
      expect(j.code).toBe("bad_url");
    }
  });

  test("swipedeck qr sanitizes origin and renders terminal QR without credentials", () => {
    expect(sanitizeQrOrigin("https://deck.example.com:8443/path?secret=123#top")).toBe("https://deck.example.com:8443");
    expect(() => sanitizeQrOrigin("http://user:pass@localhost:4177")).toThrow(/credentials/);
    expect(() => sanitizeQrOrigin("file:///etc/passwd")).toThrow(/http/);

    const out: string[] = [];
    const errs: string[] = [];
    const code = runQr({ url: "https://deck.example.com/secret?token=abc" }, (l) => out.push(l), {}, (l) => errs.push(l));
    expect(code).toBe(0);
    expect(errs).toEqual([]);
    const rendered = out.join("\n");
    expect(rendered).toContain("https://deck.example.com");
    expect(rendered).not.toContain("token=abc");
    expect(rendered).toContain("█");

    const badOut: string[] = [];
    const badErr: string[] = [];
    expect(runQr({ url: "http://alice:pw@localhost:4177" }, (l) => badOut.push(l), {}, (l) => badErr.push(l))).toBe(2);
    expect(badErr.join("\n")).toContain("credentials");
  });
});
