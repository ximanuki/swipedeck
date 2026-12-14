// Zero-dependency server-side PDF inspector & PNG page renderer.
// Primary: Poppler (`pdfinfo` + `pdftoppm` to stdout, zero temp files).
// Fallback: Ghostscript (`gs -dSAFER` to stdout, zero temp files).
// Enforces %PDF- magic header, 50 MiB file cap, 100-page cap, argv-only Bun.spawn
// (no shell), timeouts with proc.kill(), concurrency cap (3), inflight dedup, and bounded LRU caches.

import { accessSync, closeSync, constants, existsSync, openSync, readSync, statSync } from "node:fs";

export const PDF_MAX_BYTES = 50 * 1024 * 1024;
export const PDF_MAX_PAGES = 100;
export const PDF_THUMB_PX = 640;
export const PDF_FULL_PX = 1800;
export const PDF_INFO_TIMEOUT_MS = 8_000;
export const PDF_PAGE_TIMEOUT_MS = 15_000;
export const PDF_MAX_CONCURRENCY = 3;
export const PDF_INFO_CACHE_MAX = 128;
export const PDF_PNG_CACHE_MAX_BYTES = 32 * 1024 * 1024;

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const STANDARD_BIN_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] as const;

export type PdfRendererKind = "poppler" | "gs" | "none" | "too_large" | "encrypted" | "invalid";
export type PdfVariant = "thumb" | "full";

export interface PdfInfoResult {
  ok: true;
  pages: number;
  totalPages: number;
  truncated: boolean;
  renderer: PdfRendererKind;
  aspect?: number;
}

export type PdfPageResult =
  | { ok: true; png: Uint8Array<ArrayBuffer>; renderer: "poppler" | "gs" }
  | {
      ok: false;
      code: "none" | "too_large" | "encrypted" | "invalid" | "out_of_range" | "render_failed";
      status: number;
      message: string;
    };

export interface PdfCommandResult {
  code: number;
  stdout: Uint8Array<ArrayBuffer>;
  stderr: string;
  timedOut: boolean;
}

export type PdfCommandRunner = (argv: string[], timeoutMs: number) => Promise<PdfCommandResult>;

export interface PdfRendererOptions {
  resolveBinary?: (name: string) => string | null;
  runCommand?: PdfCommandRunner;
  maxBytes?: number;
  maxPages?: number;
  maxConcurrency?: number;
  infoCacheMax?: number;
  pngCacheMaxBytes?: number;
  infoTimeoutMs?: number;
  pageTimeoutMs?: number;
}

/** Searches PATH first (Bun.which), then standard macOS/Linux dirs so LaunchAgent narrow PATH still finds Homebrew binaries. */
export function resolveSystemBinary(name: string): string | null {
  const fromPath = typeof Bun !== "undefined" && typeof Bun.which === "function" ? Bun.which(name) : null;
  if (fromPath) return fromPath;
  for (const dir of STANDARD_BIN_DIRS) {
    const candidate = `${dir}/${name}`;
    if (!existsSync(candidate)) continue;
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      /* not executable */
    }
  }
  return null;
}

/** Checks for the `%PDF-` magic header within the first 1024 bytes without reading the full file. */
export function hasPdfMagic(realPath: string): boolean {
  let fd = -1;
  try {
    fd = openSync(realPath, "r");
    const buf = Buffer.alloc(1024);
    const n = readSync(fd, buf, 0, buf.length, 0);
    if (n < 5) return false;
    return buf.subarray(0, n).includes(Buffer.from("%PDF-"));
  } catch {
    return false;
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

export function isPngBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_SIG.byteLength) return false;
  for (let i = 0; i < PNG_SIG.byteLength; i++) {
    if (bytes[i] !== PNG_SIG[i]) return false;
  }
  return true;
}

export function parsePdfInfoOutput(text: string): { totalPages: number; aspect?: number } | null {
  const pagesMatch = /^Pages:\s*(\d+)/m.exec(text);
  if (!pagesMatch) return null;
  const totalPages = Number(pagesMatch[1]);
  if (!Number.isInteger(totalPages) || totalPages <= 0) return null;

  let aspect: number | undefined;
  const sizeMatch = /^Page size:\s*([\d.]+)\s*x\s*([\d.]+)/m.exec(text);
  if (sizeMatch) {
    let w = Number(sizeMatch[1]);
    let h = Number(sizeMatch[2]);
    const rotMatch = /^Page rot:\s*(-?\d+)/m.exec(text);
    const rot = rotMatch ? ((Number(rotMatch[1]) % 360) + 360) % 360 : 0;
    if (rot === 90 || rot === 270) [w, h] = [h, w];
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      aspect = Math.round((w / h) * 10000) / 10000;
    }
  }
  return { totalPages, ...(aspect !== undefined ? { aspect } : {}) };
}

export async function runPdfCommand(argv: string[], timeoutMs: number): Promise<PdfCommandResult> {
  const proc = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      /* ignore */
    }
  }, timeoutMs);
  try {
    const [stdoutBuf, stderrText, code] = await Promise.all([
      new Response(proc.stdout).arrayBuffer(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return {
      code,
      stdout: new Uint8Array(stdoutBuf),
      stderr: stderrText,
      timedOut,
    };
  } finally {
    clearTimeout(timer);
  }
}

class Semaphore {
  private active = 0;
  private queue: Array<() => void> = [];
  constructor(private readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

export class PdfRenderer {
  private readonly pdfinfoBin: string | null;
  private readonly pdftoppmBin: string | null;
  private readonly gsBin: string | null;
  private readonly runCmd: PdfCommandRunner;
  private readonly maxBytes: number;
  private readonly maxPages: number;
  private readonly infoCacheMax: number;
  private readonly pngCacheMaxBytes: number;
  private readonly infoTimeoutMs: number;
  private readonly pageTimeoutMs: number;
  private readonly sem: Semaphore;

  private infoCache = new Map<string, PdfInfoResult>();
  private infoInflight = new Map<string, Promise<PdfInfoResult>>();
  private pngCache = new Map<string, Uint8Array<ArrayBuffer>>();
  private pngCacheBytes = 0;
  private pngInflight = new Map<string, Promise<PdfPageResult>>();

  constructor(opts: PdfRendererOptions = {}) {
    const find = opts.resolveBinary ?? resolveSystemBinary;
    this.pdfinfoBin = find("pdfinfo");
    this.pdftoppmBin = find("pdftoppm");
    this.gsBin = find("gs");
    this.runCmd = opts.runCommand ?? runPdfCommand;
    this.maxBytes = opts.maxBytes ?? PDF_MAX_BYTES;
    this.maxPages = opts.maxPages ?? PDF_MAX_PAGES;
    this.infoCacheMax = opts.infoCacheMax ?? PDF_INFO_CACHE_MAX;
    this.pngCacheMaxBytes = opts.pngCacheMaxBytes ?? PDF_PNG_CACHE_MAX_BYTES;
    this.infoTimeoutMs = opts.infoTimeoutMs ?? PDF_INFO_TIMEOUT_MS;
    this.pageTimeoutMs = opts.pageTimeoutMs ?? PDF_PAGE_TIMEOUT_MS;
    this.sem = new Semaphore(Math.max(1, opts.maxConcurrency ?? PDF_MAX_CONCURRENCY));
  }

  get activeEngine(): "poppler" | "gs" | "none" {
    if (this.pdfinfoBin && this.pdftoppmBin) return "poppler";
    if (this.gsBin) return "gs";
    return "none";
  }

  get cacheStats(): { infoEntries: number; pngEntries: number; pngBytes: number } {
    return {
      infoEntries: this.infoCache.size,
      pngEntries: this.pngCache.size,
      pngBytes: this.pngCacheBytes,
    };
  }

  private fileMeta(realPath: string): { size: number; mtimeMs: number } | null {
    try {
      const st = statSync(realPath);
      if (!st.isFile()) return null;
      return { size: st.size, mtimeMs: Math.trunc(st.mtimeMs) };
    } catch {
      return null;
    }
  }

  private getCachedInfo(key: string): PdfInfoResult | undefined {
    const hit = this.infoCache.get(key);
    if (!hit) return undefined;
    this.infoCache.delete(key);
    this.infoCache.set(key, hit);
    return hit;
  }

  private setCachedInfo(key: string, value: PdfInfoResult): void {
    if (this.infoCache.has(key)) this.infoCache.delete(key);
    this.infoCache.set(key, value);
    while (this.infoCache.size > this.infoCacheMax) {
      const oldest = this.infoCache.keys().next().value;
      if (oldest === undefined) break;
      this.infoCache.delete(oldest);
    }
  }

  private getCachedPng(key: string): Uint8Array<ArrayBuffer> | undefined {
    const hit = this.pngCache.get(key);
    if (!hit) return undefined;
    this.pngCache.delete(key);
    this.pngCache.set(key, hit);
    return hit;
  }

  private setCachedPng(key: string, png: Uint8Array<ArrayBuffer>): void {
    if (png.byteLength > this.pngCacheMaxBytes) return;
    const prev = this.pngCache.get(key);
    if (prev) {
      this.pngCacheBytes -= prev.byteLength;
      this.pngCache.delete(key);
    }
    while (this.pngCacheBytes + png.byteLength > this.pngCacheMaxBytes && this.pngCache.size > 0) {
      const oldestKey = this.pngCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestVal = this.pngCache.get(oldestKey);
      this.pngCache.delete(oldestKey);
      if (oldestVal) this.pngCacheBytes -= oldestVal.byteLength;
    }
    this.pngCache.set(key, png);
    this.pngCacheBytes += png.byteLength;
  }

  async getInfo(realPath: string): Promise<PdfInfoResult> {
    const meta = this.fileMeta(realPath);
    if (!meta) {
      return { ok: true, pages: 0, totalPages: 0, truncated: false, renderer: "invalid" };
    }
    if (meta.size > this.maxBytes) {
      return { ok: true, pages: 0, totalPages: 0, truncated: false, renderer: "too_large" };
    }
    if (!hasPdfMagic(realPath)) {
      return { ok: true, pages: 0, totalPages: 0, truncated: false, renderer: "invalid" };
    }

    const engine = this.activeEngine;
    if (engine === "none") {
      return { ok: true, pages: 0, totalPages: 0, truncated: false, renderer: "none" };
    }

    const key = `${realPath}:${meta.mtimeMs}:${meta.size}:info`;
    const cached = this.getCachedInfo(key);
    if (cached) return cached;

    const inflight = this.infoInflight.get(key);
    if (inflight) return inflight;

    const task = this.sem
      .run(async (): Promise<PdfInfoResult> => {
        if (engine === "poppler" && this.pdfinfoBin) {
          const res = await this.runCmd([this.pdfinfoBin, realPath], this.infoTimeoutMs);
          if (res.timedOut) {
            return { ok: true, pages: 0, totalPages: 0, truncated: false, renderer: "invalid" };
          }
          const outText = new TextDecoder().decode(res.stdout);
          if (res.code !== 0) {
            const encrypted = /incorrect password|password|encrypt/i.test(res.stderr) || /incorrect password|password/i.test(outText);
            return { ok: true, pages: 0, totalPages: 0, truncated: false, renderer: encrypted ? "encrypted" : "invalid" };
          }
          const parsed = parsePdfInfoOutput(outText);
          if (!parsed) {
            return { ok: true, pages: 0, totalPages: 0, truncated: false, renderer: "invalid" };
          }
          const pages = Math.min(parsed.totalPages, this.maxPages);
          const result: PdfInfoResult = {
            ok: true,
            pages,
            totalPages: parsed.totalPages,
            truncated: parsed.totalPages > this.maxPages,
            renderer: "poppler",
            ...(parsed.aspect !== undefined ? { aspect: parsed.aspect } : {}),
          };
          this.setCachedInfo(key, result);
          return result;
        }

        if (engine === "gs" && this.gsBin) {
          const res = await this.runCmd(
            [
              this.gsBin,
              "-dSAFER",
              "-dNODISPLAY",
              "-dBATCH",
              "-dNOPAUSE",
              "-q",
              `--permit-file-read=${realPath}`,
              `-sFileName=${realPath}`,
              "-c",
              "FileName (r) file runpdfbegin pdfpagecount = quit",
            ],
            this.infoTimeoutMs,
          );
          if (res.timedOut) {
            return { ok: true, pages: 0, totalPages: 0, truncated: false, renderer: "invalid" };
          }
          const outText = new TextDecoder().decode(res.stdout).trim();
          if (res.code !== 0) {
            const encrypted = /password|encrypt/i.test(res.stderr) || /password|encrypt/i.test(outText);
            return { ok: true, pages: 0, totalPages: 0, truncated: false, renderer: encrypted ? "encrypted" : "invalid" };
          }
          const m = /(\d+)/.exec(outText);
          const totalPages = m ? Number(m[1]) : 0;
          if (!Number.isInteger(totalPages) || totalPages <= 0) {
            return { ok: true, pages: 0, totalPages: 0, truncated: false, renderer: "invalid" };
          }
          const pages = Math.min(totalPages, this.maxPages);
          const result: PdfInfoResult = {
            ok: true,
            pages,
            totalPages,
            truncated: totalPages > this.maxPages,
            renderer: "gs",
          };
          this.setCachedInfo(key, result);
          return result;
        }

        return { ok: true, pages: 0, totalPages: 0, truncated: false, renderer: "none" };
      })
      .finally(() => {
        this.infoInflight.delete(key);
      });

    this.infoInflight.set(key, task);
    return task;
  }

  async renderPage(realPath: string, page: number, variant: PdfVariant): Promise<PdfPageResult> {
    if (!Number.isInteger(page) || page <= 0) {
      return { ok: false, code: "out_of_range", status: 404, message: "invalid PDF page number" };
    }
    const meta = this.fileMeta(realPath);
    if (!meta) {
      return { ok: false, code: "invalid", status: 422, message: "PDF file unreadable" };
    }
    const info = await this.getInfo(realPath);
    if (info.renderer === "none") {
      return { ok: false, code: "none", status: 503, message: "PDF renderer unavailable" };
    }
    if (info.renderer === "too_large") {
      return { ok: false, code: "too_large", status: 413, message: "PDF exceeds size limit" };
    }
    if (info.renderer === "encrypted") {
      return { ok: false, code: "encrypted", status: 422, message: "PDF is password-protected" };
    }
    if (info.renderer === "invalid" || info.pages <= 0) {
      return { ok: false, code: "invalid", status: 422, message: "Invalid PDF file" };
    }
    if (page > info.pages) {
      return { ok: false, code: "out_of_range", status: 404, message: "PDF page out of range" };
    }

    const key = `${realPath}:${meta.mtimeMs}:${meta.size}:${page}:${variant}`;
    const cached = this.getCachedPng(key);
    if (cached) return { ok: true, png: cached, renderer: info.renderer };

    const inflight = this.pngInflight.get(key);
    if (inflight) return inflight;

    const engine = info.renderer;
    const task = this.sem
      .run(async (): Promise<PdfPageResult> => {
        let argv: string[];
        if (engine === "poppler" && this.pdftoppmBin) {
          const px = variant === "thumb" ? PDF_THUMB_PX : PDF_FULL_PX;
          argv = [this.pdftoppmBin, "-png", "-f", String(page), "-l", String(page), "-scale-to", String(px), realPath];
        } else if (engine === "gs" && this.gsBin) {
          const dpi = variant === "thumb" ? 96 : 180;
          argv = [
            this.gsBin,
            "-dSAFER",
            "-dBATCH",
            "-dNOPAUSE",
            "-q",
            "-sDEVICE=png16m",
            `-r${dpi}`,
            `-dFirstPage=${page}`,
            `-dLastPage=${page}`,
            "-sOutputFile=%stdout",
            realPath,
          ];
        } else {
          return { ok: false, code: "none", status: 503, message: "PDF renderer unavailable" };
        }

        const res = await this.runCmd(argv, this.pageTimeoutMs);
        if (res.timedOut) {
          return { ok: false, code: "render_failed", status: 504, message: "PDF render timed out" };
        }
        if (res.code !== 0 || !isPngBytes(res.stdout)) {
          const encrypted = /password|encrypt/i.test(res.stderr);
          if (encrypted) {
            return { ok: false, code: "encrypted", status: 422, message: "PDF is password-protected" };
          }
          return { ok: false, code: "render_failed", status: 422, message: "PDF page render failed" };
        }
        this.setCachedPng(key, res.stdout);
        return { ok: true, png: res.stdout, renderer: engine };
      })
      .finally(() => {
        this.pngInflight.delete(key);
      });

    this.pngInflight.set(key, task);
    return task;
  }
}
