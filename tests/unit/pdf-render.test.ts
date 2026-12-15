import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodePng } from "../../scripts/build";
import { guessAspect, mediaKind } from "../../src/server/card-core";
import { createApp } from "../../src/server/index";
import {
  hasPdfMagic,
  isPngBytes,
  parsePdfInfoOutput,
  PdfRenderer,
  type PdfCommandResult,
} from "../../src/server/pdf-render";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

function buildMinimalMultiPagePdf(pageCount: number): Buffer {
  const kids: string[] = [];
  const objects: string[] = [];
  const firstPageObj = 3;
  const fontObj = firstPageObj + pageCount;
  const firstStreamObj = fontObj + 1;

  for (let i = 0; i < pageCount; i++) {
    kids.push(`${firstPageObj + i} 0 R`);
  }
  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pageCount} >>\nendobj\n`);
  for (let i = 0; i < pageCount; i++) {
    objects.push(
      `${firstPageObj + i} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontObj} 0 R >> >> /Contents ${firstStreamObj + i} 0 R >>\nendobj\n`,
    );
  }
  objects.push(`${fontObj} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`);
  for (let i = 0; i < pageCount; i++) {
    const body = `0.1 0.25 0.48 rg 40 700 515 90 re f\n1 1 1 rg BT /F1 24 Tf 60 735 Td (Test Page ${i + 1} of ${pageCount}) Tj ET\n`;
    objects.push(`${firstStreamObj + i} 0 obj\n<< /Length ${Buffer.byteLength(body, "utf8")} >>\nstream\n${body}endstream\nendobj\n`);
  }

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "utf8")];
  const offsets: number[] = [0];
  let off = chunks[0]!.byteLength;
  for (const obj of objects) {
    offsets.push(off);
    const b = Buffer.from(obj, "utf8");
    chunks.push(b);
    off += b.byteLength;
  }
  const xrefStart = off;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, "utf8"));
  return Buffer.concat(chunks);
}

const TINY_PNG = new Uint8Array(encodePng(4, 4, new Uint8Array(4 * 4 * 4).fill(200)));

describe("PDF media classification & aspect heuristics", () => {
  test("mediaKind classifies application/pdf as pdf and octet-stream as file", () => {
    expect(mediaKind("application/pdf")).toBe("pdf");
    expect(mediaKind("application/octet-stream")).toBe("file");
  });

  test("guessAspect defaults PDFs to A4 portrait and recognizes landscape/slide hints", () => {
    expect(guessAspect("spec.pdf")).toBeCloseTo(210 / 297, 4);
    expect(guessAspect("document", "application/pdf")).toBeCloseTo(210 / 297, 4);
    expect(guessAspect("deck-slide.pdf")).toBeCloseTo(16 / 9, 4);
    expect(guessAspect("report-landscape.pdf")).toBeCloseTo(16 / 9, 4);
    expect(guessAspect("pitch_16x9.pdf")).toBeCloseTo(16 / 9, 4);
    expect(guessAspect("横長資料.pdf")).toBeCloseTo(16 / 9, 4);
  });

  test("parsePdfInfoOutput extracts pages and accounts for Page rot 90/270", () => {
    const upright = parsePdfInfoOutput("Title: Spec\nPages:          12\nPage size:      595.28 x 841.89 pts (A4)\nPage rot:       0\n");
    expect(upright?.totalPages).toBe(12);
    expect(upright?.aspect).toBeCloseTo(595.28 / 841.89, 3);

    const rotated = parsePdfInfoOutput("Pages: 4\nPage size: 595 x 842 pts\nPage rot: 90\n");
    expect(rotated?.totalPages).toBe(4);
    expect(rotated?.aspect).toBeCloseTo(842 / 595, 3);
  });
});

describe("PdfRenderer security, limits, fallback, caching, concurrency", () => {
  test("validates %PDF- magic header and rejects invalid/corrupt files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-pdf-unit-"));
    try {
      const notPdf = join(dir, "fake.pdf");
      writeFileSync(notPdf, "NOT A PDF FILE");
      expect(hasPdfMagic(notPdf)).toBe(false);

      const renderer = new PdfRenderer();
      const info = await renderer.getInfo(notPdf);
      expect(info).toEqual({ ok: true, pages: 0, totalPages: 0, truncated: false, renderer: "invalid" });
      const page = await renderer.renderPage(notPdf, 1, "thumb");
      expect(page.ok).toBe(false);
      if (!page.ok) {
        expect(page.code).toBe("invalid");
        expect(page.status).toBe(422);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("enforces maxBytes (too_large) and maxPages (truncated + out_of_range)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-pdf-limits-"));
    try {
      const pdfPath = join(dir, "spec.pdf");
      writeFileSync(pdfPath, buildMinimalMultiPagePdf(3));

      const tooLarge = new PdfRenderer({ maxBytes: 10 });
      expect(await tooLarge.getInfo(pdfPath)).toEqual({ ok: true, pages: 0, totalPages: 0, truncated: false, renderer: "too_large" });
      const resLarge = await tooLarge.renderPage(pdfPath, 1, "full");
      expect(resLarge.ok).toBe(false);
      if (!resLarge.ok) expect(resLarge.status).toBe(413);

      const capped = new PdfRenderer({
        maxPages: 2,
        resolveBinary: (n) => (n === "pdfinfo" || n === "pdftoppm" ? `/fake/${n}` : null),
        runCommand: async (argv): Promise<PdfCommandResult> => {
          if (argv[0] === "/fake/pdfinfo") {
            return { code: 0, stdout: new TextEncoder().encode("Pages: 150\nPage size: 595 x 842 pts\n"), stderr: "", timedOut: false };
          }
          return { code: 0, stdout: TINY_PNG, stderr: "", timedOut: false };
        },
      });
      const info = await capped.getInfo(pdfPath);
      expect(info.pages).toBe(2);
      expect(info.totalPages).toBe(150);
      expect(info.truncated).toBe(true);
      expect(info.renderer).toBe("poppler");

      const oor = await capped.renderPage(pdfPath, 3, "thumb");
      expect(oor.ok).toBe(false);
      if (!oor.ok) {
        expect(oor.code).toBe("out_of_range");
        expect(oor.status).toBe(404);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handles encrypted PDFs, missing renderer (none), and Ghostscript (-dSAFER) fallback", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-pdf-engines-"));
    try {
      const pdfPath = join(dir, "doc.pdf");
      writeFileSync(pdfPath, buildMinimalMultiPagePdf(2));

      const encRenderer = new PdfRenderer({
        resolveBinary: (n) => (n === "pdfinfo" || n === "pdftoppm" ? `/fake/${n}` : null),
        runCommand: async (): Promise<PdfCommandResult> => ({
          code: 1,
          stdout: new Uint8Array(),
          stderr: "Command Line Error: Incorrect password",
          timedOut: false,
        }),
      });
      expect((await encRenderer.getInfo(pdfPath)).renderer).toBe("encrypted");
      const encPage = await encRenderer.renderPage(pdfPath, 1, "full");
      expect(encPage.ok).toBe(false);
      if (!encPage.ok) expect(encPage.code).toBe("encrypted");

      const noneRenderer = new PdfRenderer({ resolveBinary: () => null });
      expect(noneRenderer.activeEngine).toBe("none");
      expect((await noneRenderer.getInfo(pdfPath)).renderer).toBe("none");
      const nonePage = await noneRenderer.renderPage(pdfPath, 1, "full");
      expect(nonePage.ok).toBe(false);
      if (!nonePage.ok) {
        expect(nonePage.code).toBe("none");
        expect(nonePage.status).toBe(503);
      }

      const gsCalls: string[][] = [];
      const gsRenderer = new PdfRenderer({
        resolveBinary: (n) => (n === "gs" ? "/fake/gs" : null),
        runCommand: async (argv): Promise<PdfCommandResult> => {
          gsCalls.push(argv);
          if (argv.includes("-dNODISPLAY")) {
            return { code: 0, stdout: new TextEncoder().encode("2\n"), stderr: "", timedOut: false };
          }
          return { code: 0, stdout: TINY_PNG, stderr: "", timedOut: false };
        },
      });
      expect(gsRenderer.activeEngine).toBe("gs");
      expect((await gsRenderer.getInfo(pdfPath)).pages).toBe(2);
      const gsPage = await gsRenderer.renderPage(pdfPath, 1, "thumb");
      expect(gsPage.ok).toBe(true);
      expect(gsCalls.every((a) => a.includes("-dSAFER"))).toBe(true);
      expect(gsCalls[1]).toContain("-sDEVICE=png16m");
      expect(gsCalls[1]).toContain("-sOutputFile=%stdout");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("enforces bounded LRU PNG cache, inflight dedup, and concurrency cap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-pdf-lru-"));
    try {
      const pdfPath = join(dir, "five.pdf");
      writeFileSync(pdfPath, buildMinimalMultiPagePdf(5));

      let active = 0;
      let peakActive = 0;
      let renderSpawns = 0;
      const renderer = new PdfRenderer({
        maxConcurrency: 2,
        pngCacheMaxBytes: TINY_PNG.byteLength * 2 + 4,
        resolveBinary: (n) => (n === "pdfinfo" || n === "pdftoppm" ? `/fake/${n}` : null),
        runCommand: async (argv): Promise<PdfCommandResult> => {
          active++;
          peakActive = Math.max(peakActive, active);
          await Bun.sleep(15);
          active--;
          if (argv[0] === "/fake/pdfinfo") {
            return { code: 0, stdout: new TextEncoder().encode("Pages: 5\nPage size: 595 x 842 pts\n"), stderr: "", timedOut: false };
          }
          renderSpawns++;
          return { code: 0, stdout: new Uint8Array(TINY_PNG), stderr: "", timedOut: false };
        },
      });

      // Two concurrent calls for the exact same page deduplicate to 1 spawn
      const [a, b] = await Promise.all([renderer.renderPage(pdfPath, 1, "thumb"), renderer.renderPage(pdfPath, 1, "thumb")]);
      expect(a.ok && b.ok).toBe(true);
      expect(renderSpawns).toBe(1);

      // Cached hit causes 0 additional spawns
      const cached = await renderer.renderPage(pdfPath, 1, "thumb");
      expect(cached.ok).toBe(true);
      expect(renderSpawns).toBe(1);

      // 4 concurrent distinct pages respect maxConcurrency=2 and evict LRU beyond 2-item byte budget
      await Promise.all([
        renderer.renderPage(pdfPath, 2, "thumb"),
        renderer.renderPage(pdfPath, 3, "thumb"),
        renderer.renderPage(pdfPath, 4, "thumb"),
        renderer.renderPage(pdfPath, 5, "thumb"),
      ]);
      expect(peakActive).toBeLessThanOrEqual(2);
      expect(renderer.cacheStats.pngEntries).toBeLessThanOrEqual(2);
      expect(renderer.cacheStats.pngBytes).toBeLessThanOrEqual(TINY_PNG.byteLength * 2 + 4);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("renders real 3-page PDF via system Poppler and serves HTTP/HEAD endpoints with proper CSP", async () => {
    const probe = new PdfRenderer();
    if (probe.activeEngine === "none") {
      throw new Error(
        "No PDF rendering backend found (requires Poppler `pdfinfo`/`pdftoppm` or Ghostscript `gs`). " +
          "Install Poppler: macOS `brew install poppler` · Debian/Ubuntu `sudo apt-get install -y poppler-utils`.",
      );
    }
    const dir = mkdtempSync(join(tmpdir(), "sd-pdf-http-"));
    try {
      const pdfPath = join(dir, "spec-3p.pdf");
      const pngPath = join(dir, "sample.png");
      writeFileSync(pdfPath, buildMinimalMultiPagePdf(3));
      writeFileSync(pngPath, TINY_PNG);

      const app = createApp({
        liveEnabled: true,
        mediaPolicy: buildMediaPolicy({ roots: [dir] }),
        allowedHosts: buildAllowedHosts(""),
        lexiconPath: null,
        historyStorePath: null,
        inboxStorePath: null,
        providers: "orca",
        log: () => {},
      });

      const pdfEntry = app.registry.register(pdfPath, "spec-3p.pdf");
      const pngEntry = app.registry.register(pngPath, "sample.png");
      expect(pdfEntry?.mime).toBe("application/pdf");
      expect(pngEntry?.mime).toBe("image/png");

      const req = (path: string, method = "GET") =>
        app.fetch(new Request(`http://127.0.0.1:4177${path}`, { method, headers: { Host: "127.0.0.1:4177" } }));

      // Raw PDF uses non-sandbox CSP so browsers open it cleanly in a new tab; X-Frame-Options & nosniff preserved
      const rawPdfRes = await req(`/api/media/${pdfEntry!.id}`);
      expect(rawPdfRes.status).toBe(200);
      expect(rawPdfRes.headers.get("content-type")).toBe("application/pdf");
      expect(rawPdfRes.headers.get("content-security-policy")).toBe("default-src 'none'; object-src 'self'; frame-ancestors 'none'");
      expect(rawPdfRes.headers.get("x-frame-options")).toBe("DENY");
      expect(rawPdfRes.headers.get("x-content-type-options")).toBe("nosniff");

      // Non-PDF media keeps strict sandbox CSP
      const rawPngRes = await req(`/api/media/${pngEntry!.id}`);
      expect(rawPngRes.status).toBe(200);
      expect(rawPngRes.headers.get("content-security-policy")).toContain("sandbox");

      // PDF info JSON (GET & HEAD)
      const infoRes = await req(`/api/media/${pdfEntry!.id}/pdf`);
      expect(infoRes.status).toBe(200);
      expect(infoRes.headers.get("cache-control")).toBe("private, max-age=300");
      const infoText = await infoRes.text();
      const expectedInfoLen = String(Buffer.byteLength(infoText));
      expect(infoRes.headers.get("content-length")).toBe(expectedInfoLen);
      const infoJson = JSON.parse(infoText) as { ok: boolean; pages: number; totalPages: number; truncated: boolean; renderer: string; aspect?: number };
      expect(infoJson.ok).toBe(true);
      expect(infoJson.pages).toBe(3);
      expect(infoJson.totalPages).toBe(3);
      expect(infoJson.truncated).toBe(false);
      expect(["poppler", "gs"]).toContain(infoJson.renderer);

      const infoHead = await req(`/api/media/${pdfEntry!.id}/pdf`, "HEAD");
      expect(infoHead.status).toBe(200);
      expect(infoHead.headers.get("content-length")).toBe(expectedInfoLen);
      expect((await infoHead.arrayBuffer()).byteLength).toBe(0);

      // Rendered PNG pages (thumb + full + HEAD)
      const p1Thumb = await req(`/api/media/${pdfEntry!.id}/pdf/page/1?thumb=1`);
      expect(p1Thumb.status).toBe(200);
      expect(p1Thumb.headers.get("content-type")).toBe("image/png");
      expect(p1Thumb.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(p1Thumb.headers.get("cache-control")).toBe("private, max-age=600");
      expect(isPngBytes(new Uint8Array(await p1Thumb.arrayBuffer()))).toBe(true);

      const p2Full = await req(`/api/media/${pdfEntry!.id}/pdf/page/2`);
      expect(p2Full.status).toBe(200);
      expect(isPngBytes(new Uint8Array(await p2Full.arrayBuffer()))).toBe(true);

      const p2Head = await req(`/api/media/${pdfEntry!.id}/pdf/page/2`, "HEAD");
      expect(p2Head.status).toBe(200);
      expect(p2Head.headers.get("content-type")).toBe("image/png");
      expect((await p2Head.arrayBuffer()).byteLength).toBe(0);

      // Bounds & wrong-type checks -> 404
      expect((await req(`/api/media/${pdfEntry!.id}/pdf/page/0`)).status).toBe(404);
      expect((await req(`/api/media/${pdfEntry!.id}/pdf/page/4`)).status).toBe(404);
      expect((await req(`/api/media/${pdfEntry!.id}/pdf/page/abc`)).status).toBe(404);
      expect((await req(`/api/media/${pngEntry!.id}/pdf`)).status).toBe(404);
      expect((await req(`/api/media/${pngEntry!.id}/pdf/page/1`)).status).toBe(404);
      expect((await req(`/api/media/${"0".repeat(32)}/pdf`)).status).toBe(404);

      // Missing renderer -> 200 renderer:"none" on /pdf and 503 on /pdf/page/1
      const appNone = createApp({
        liveEnabled: true,
        mediaPolicy: buildMediaPolicy({ roots: [dir] }),
        allowedHosts: buildAllowedHosts(""),
        lexiconPath: null,
        historyStorePath: null,
        inboxStorePath: null,
        providers: "orca",
        pdfRenderer: new PdfRenderer({ resolveBinary: () => null }),
        log: () => {},
      });
      const noneEntry = appNone.registry.register(pdfPath, "spec-3p.pdf")!;
      const noneInfo = await appNone.fetch(new Request(`http://127.0.0.1:4177/api/media/${noneEntry.id}/pdf`, { headers: { Host: "127.0.0.1:4177" } }));
      expect(noneInfo.status).toBe(200);
      expect(((await noneInfo.json()) as { renderer: string }).renderer).toBe("none");
      const nonePage = await appNone.fetch(new Request(`http://127.0.0.1:4177/api/media/${noneEntry.id}/pdf/page/1`, { headers: { Host: "127.0.0.1:4177" } }));
      expect(nonePage.status).toBe(503);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("renders real 3-page PDF via system Ghostscript (-dSAFER --permit-file-read) including spaces & parentheses in filename", async () => {
    const gsPath =
      Bun.which("gs") ??
      (["/opt/homebrew/bin/gs", "/usr/local/bin/gs", "/usr/bin/gs"].find((p) => Bun.file(p).size > 0) ?? null);
    if (!gsPath) return;

    const dir = mkdtempSync(join(tmpdir(), "sd-pdf-gs-real-"));
    try {
      const pdfPath = join(dir, "spec (v1).pdf");
      writeFileSync(pdfPath, buildMinimalMultiPagePdf(3));
      const renderer = new PdfRenderer({
        resolveBinary: (name) => (name === "gs" ? gsPath : null),
      });
      expect(renderer.activeEngine).toBe("gs");

      const info = await renderer.getInfo(pdfPath);
      expect(info).toEqual({
        ok: true,
        pages: 3,
        totalPages: 3,
        truncated: false,
        renderer: "gs",
      });

      const page1 = await renderer.renderPage(pdfPath, 1, "thumb");
      expect(page1.ok).toBe(true);
      if (page1.ok) {
        expect(page1.renderer).toBe("gs");
        expect(isPngBytes(page1.png)).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
