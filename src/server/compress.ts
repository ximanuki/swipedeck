// Smaller answers for the page (#568): gzip for the build's text files and for the list JSON, and
// "not modified" (304) for the build's files.
//
// What never goes through here: attachments, card media, saved files, ranges and the live stream. The
// app checks a saved file against `X-SwipeDeck-Length`, so those bytes are sent exactly as they are.
//
// Length side channel: a compressed answer must not hold a secret next to text someone else can choose
// (its size would tell how much of the secret was guessed). The page's HTML holds the session token but
// only the build's own text; the JSON routes below hold bots' text but no token.

import { statSync } from "node:fs";

/** Below this gzip saves next to nothing (the headers of one answer are already about 500 bytes). */
export const GZIP_MIN_BYTES = 1024;

/** The lists the page and the Android app ask for again and again. Exact paths: nothing else is compressed. */
export const GZIP_JSON_PATHS: ReadonlySet<string> = new Set([
  "/api/agent/thread",
  "/api/agent/unread",
  "/api/bots",
  "/api/history",
  "/api/lexicon",
  "/api/queue",
  "/api/summary",
]);

/** Text files of the build (not images: an .svg is one too). */
const GZIP_STATIC_EXT: ReadonlySet<string> = new Set([".css", ".html", ".js", ".json", ".map", ".txt", ".webmanifest"]);

/** Whether `Accept-Encoding` asks for gzip. Absent, `q=0`, an unreadable weight or a preferred `identity`: no. */
export function acceptsGzip(header: string | null): boolean {
  if (!header) return false;
  const weights = new Map<string, number>();
  for (const part of header.split(",")) {
    const [rawName, ...params] = part.split(";");
    const name = rawName!.trim().toLowerCase();
    if (!name) continue;
    let q = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*(.*?)\s*$/i.exec(p);
      if (m) q = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(m[1]!) ? Number(m[1]) : 0;
    }
    weights.set(name === "x-gzip" ? "gzip" : name, q);
  }
  const gzip = weights.get("gzip") ?? weights.get("*") ?? 0;
  return gzip > 0 && gzip >= (weights.get("identity") ?? 0);
}

/** `If-None-Match` against one tag: a list, weak tags (`W/`) and `*` all count (RFC 9110, weak comparison). */
export function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  const opaque = (tag: string) => tag.replace(/^W\//, "");
  const wanted = opaque(etag);
  // A tag may hold a comma itself, so the list is read tag by tag, never split.
  return (header.match(/(?:W\/)?"[^"]*"/g) ?? []).some((tag) => opaque(tag) === wanted);
}

export function gzip(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return Bun.gzipSync(bytes as Uint8Array<ArrayBuffer>);
}

/** The same JSON answer, compressed when it is one of the lists, large enough and the client asked for it. */
export async function gzipJson(req: Request, path: string, res: Response): Promise<Response> {
  if (!GZIP_JSON_PATHS.has(path) || res.status !== 200 || req.method === "HEAD") return res;
  const headers = new Headers(res.headers);
  headers.append("Vary", "Accept-Encoding");
  const body = new Uint8Array(await res.arrayBuffer());
  if (body.byteLength < GZIP_MIN_BYTES || !acceptsGzip(req.headers.get("accept-encoding"))) return new Response(body, { status: 200, headers });
  headers.set("Content-Encoding", "gzip");
  return new Response(gzip(body), { status: 200, headers });
}

interface PackedFile {
  /** What the file on disk looked like: another one means its content is read again. */
  stamp: string;
  etag: string;
  gz: Uint8Array<ArrayBuffer> | null;
}

/**
 * Serves the build's files. Kept in memory per file: its tag, and for text its compressed form. Both are
 * thrown away as soon as the file on disk is another one, so a new build is served without a restart.
 */
export class StaticFiles {
  private readonly packed = new Map<string, PackedFile>();

  /** `real` is a file the caller already allowed; `headers` go on every answer, a 304 included. */
  async respond(req: Request, real: string, ext: string, headers: Record<string, string>): Promise<Response> {
    const text = GZIP_STATIC_EXT.has(ext);
    const out: Record<string, string> = text ? { ...headers, Vary: "Accept-Encoding" } : { ...headers };
    // A range counts bytes of the file as it is.
    if (req.headers.has("range")) return new Response(Bun.file(real), { headers: out });
    const file = await this.read(real, text);
    out.ETag = file.etag;
    // Bun (1.3.14) adds `Content-Length: 0` to every 304 and overwrites any other value; browsers ignore it there.
    if (etagMatches(req.headers.get("if-none-match"), file.etag)) return new Response(null, { status: 304, headers: out });
    if (file.gz && acceptsGzip(req.headers.get("accept-encoding"))) {
      return new Response(file.gz, { headers: { ...out, "Content-Encoding": "gzip" } });
    }
    return new Response(Bun.file(real), { headers: out });
  }

  private async read(real: string, text: boolean): Promise<PackedFile> {
    // Taken before the content: a file replaced while it is read has another stamp the next time.
    const st = statSync(real);
    const stamp = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
    const known = this.packed.get(real);
    if (known?.stamp === stamp) return known;
    const bytes = await Bun.file(real).bytes();
    const gz = text && bytes.byteLength >= GZIP_MIN_BYTES ? gzip(bytes) : null;
    // Weak: the plain and the compressed answer are the same file, not the same bytes.
    const next: PackedFile = { stamp, etag: `W/"${new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 32)}"`, gz };
    this.packed.set(real, next);
    return next;
  }
}
