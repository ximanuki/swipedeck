// Shared media download helpers (zero runtime deps; used by both server and client).
// - RFC 5987 Content-Disposition: attachment builder with CRLF / control-char / header-injection protection
// - Basename-only filename sanitization with MIME-based extension completion
// - Strict client URL allowlist & ?download=1 URL builder (rejects javascript:, data:text/html, data:image/svg+xml, external origins)

const FILENAME_MAX_LEN = 120;

/** Ensures a string contains no unpaired UTF-16 surrogates (ES2024 toWellFormed with pure fallback). */
export function toWellFormedUtf16(s: string): string {
  const native = (s as string & { toWellFormed?: () => string }).toWellFormed;
  if (typeof native === "function") return native.call(s);
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += s[i]! + s[i + 1]!;
        i++;
      } else {
        out += "\uFFFD";
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += "\uFFFD";
    } else {
      out += s[i]!;
    }
  }
  return out;
}

/** Canonical extension for supported media / attachment MIME types. */
export const MIME_TO_EXTENSION: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/avif": ".avif",
  "image/svg+xml": ".svg",
  "image/vnd.adobe.photoshop": ".psd",
  "application/vnd.adobe.photoshop": ".psd",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
  "audio/mpeg": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/mp4": ".m4a",
  "audio/aac": ".aac",
  "audio/ogg": ".ogg",
  "audio/opus": ".opus",
  "audio/flac": ".flac",
  "audio/webm": ".weba",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "application/json": ".json",
  "text/csv": ".csv",
  "text/tab-separated-values": ".tsv",
  "application/yaml": ".yaml",
  "text/yaml": ".yaml",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "application/postscript": ".ai",
  "application/vnd.adobe.illustrator": ".ai",
};

/** Returns canonical leading-dot extension for a MIME type (stripping parameters), or "". */
export function mimeToExtension(mime?: string | null): string {
  if (typeof mime !== "string") return "";
  const base = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  return MIME_TO_EXTENSION[base] ?? "";
}

/** Safely slices UTF-16 to at most `maxLen` code units without leaving a trailing unpaired high surrogate. */
function sliceUtf16Safe(s: string, maxLen: number): string {
  if (s.length <= maxLen) return s;
  let cut = s.slice(0, Math.max(0, maxLen));
  if (cut.length > 0) {
    const last = cut.charCodeAt(cut.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      cut = cut.slice(0, -1);
    }
  }
  return toWellFormedUtf16(cut);
}

/** What may be an extension by its shape: also the `.24` of a date or the `.5` of "No.5". */
const EXT_SHAPE_RE = /(\.[a-z0-9]{1,8})$/i;

/** The extensions there are: one for each type above, other spellings of them, and files that often come along. */
const KNOWN_EXTENSIONS: ReadonlySet<string> = new Set([
  ...Object.values(MIME_TO_EXTENSION),
  ...(".jpeg .jpe .jfif .tif .tiff .heic .heif .bmp .ico .eps " +
    ".m4v .3gp .mkv .avi .mpg .mpeg .aif .aiff .oga .mid " +
    ".yml .htm .html .markdown .log .xml .srt .vtt .ini .toml .rtf .css .js .ts .py .sh .sql " +
    ".doc .xls .ppt .odt .ods .odp .key .pages .numbers .epub .zip .gz .7z .tar .tgz .rar .exe .apk .dmg").split(" "),
]);

/**
 * Produces a safe basename-only download filename:
 * - Strips all directory components (`/` and `\`) so local paths are never exposed
 * - Removes CR/LF/NUL/control chars, bidi overrides, and filesystem-unsafe punctuation
 * - Strips leading dots (no hidden/traversal names)
 * - Appends the extension of the MIME type unless the name ends in one there is; a type without one leaves the name
 */
export function safeDownloadFilename(rawName?: string | null, mime?: string | null): string {
  const mimeExt = mimeToExtension(mime);
  const raw = String(rawName ?? "");
  // Extract the final path segment (basename only); ignore trailing slashes.
  const segments = raw.split(/[\\/]+/).filter((seg) => seg.length > 0);
  const leaf = segments.length > 0 ? segments[segments.length - 1]! : "";

  let cleaned = toWellFormedUtf16(
    leaf
      .replace(/[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, " ")
      .replace(/[<>:"|?*]/g, "_")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^\.+/, "")
      .replace(/\.+$/, "")
      .trim(),
  );

  if (!cleaned || cleaned === "." || cleaned === "..") {
    return mimeExt ? `attachment${mimeExt}` : "attachment";
  }

  const extMatch = EXT_SHAPE_RE.exec(cleaned);
  const hasValidExt = Boolean(extMatch && extMatch.index > 0 && (!mimeExt || KNOWN_EXTENSIONS.has(extMatch[1]!.toLowerCase())));
  let ext = hasValidExt ? extMatch![1]! : "";
  let stem = hasValidExt ? cleaned.slice(0, extMatch!.index) : cleaned;

  if (!hasValidExt && mimeExt) {
    ext = mimeExt;
  }

  const maxStemLen = Math.max(1, FILENAME_MAX_LEN - ext.length);
  stem = sliceUtf16Safe(stem, maxStemLen).trim().replace(/\.+$/, "").trim();
  if (!stem) stem = "attachment";
  return toWellFormedUtf16(`${stem}${ext}`);
}

/**
 * RFC 5987 Content-Disposition: attachment header value.
 * Always sanitizes filename (basename only, no CRLF/control chars, MIME extension fallback)
 * and emits both quoted ASCII `filename="..."` and UTF-8 `filename*=UTF-8''...`.
 */
export function contentDispositionAttachment(fileName: string, mime?: string | null): string {
  const safe = safeDownloadFilename(fileName, mime);
  const extMatch = EXT_SHAPE_RE.exec(safe);
  const safeExt = extMatch && extMatch.index > 0 ? extMatch[1]! : "";
  const rawAscii = safe
    .replace(/[^\x20-\x7E]/g, "_")
    .replace(/["\\;/]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  const asciiStem = safeExt && rawAscii.endsWith(safeExt) ? rawAscii.slice(0, -safeExt.length) : rawAscii;
  const ascii = /[A-Za-z0-9]/.test(asciiStem) ? rawAscii : `attachment${safeExt}`;
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** True when the request URL explicitly includes `?download=1`. */
export function isDownloadRequested(reqOrUrl: Request | URL): boolean {
  try {
    const url = reqOrUrl instanceof URL ? reqOrUrl : new URL(reqOrUrl.url);
    return url.searchParams.get("download") === "1";
  } catch {
    return false;
  }
}

/**
 * Response header with the whole file's size in bytes. A relay between the server and the device may
 * drop or change `Content-Length` (chunked, compressed), so a saved file is checked against this one.
 */
export const DOWNLOAD_LENGTH_HEADER = "X-SwipeDeck-Length";

/**
 * `DOWNLOAD_LENGTH_HEADER` for a full (200) `?download=1` response, else nothing. A partial (206)
 * response goes without it: its body is shorter than the file, and `Content-Range` names the total.
 */
export function downloadLengthHeader(download: boolean, size: number): Record<string, string> {
  return download ? { [DOWNLOAD_LENGTH_HEADER]: String(size) } : {};
}

/**
 * Extracts and sanitizes a filename from an HTTP `Content-Disposition` header
 * (prefers RFC 5987 `filename*=UTF-8''...`, falls back to quoted/unquoted `filename=...`).
 * Returns `null` when the header does not contain a usable filename.
 */
export function parseContentDispositionFilename(
  header: string | null | undefined,
  fallbackMime?: string | null,
): string | null {
  if (typeof header !== "string" || !header.trim()) return null;
  const starMatch = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;\r\n]+)/i.exec(header);
  if (starMatch?.[1]) {
    try {
      const decoded = decodeURIComponent(starMatch[1].trim().replace(/^"|"$/g, ""));
      if (decoded.trim()) return safeDownloadFilename(decoded, fallbackMime);
    } catch {
      /* fall through to ASCII filename */
    }
  }
  const plainMatch = /filename\s*=\s*(?:"([^"\r\n]+)"|([^;\s\r\n]+))/i.exec(header);
  const raw = plainMatch?.[1] ?? plainMatch?.[2];
  if (raw && raw.trim()) {
    return safeDownloadFilename(raw, fallbackMime);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Client-side download URL allowlist & ?download=1 builder
// ---------------------------------------------------------------------------

/**
 * Canonical same-origin SWIPEDECK media route patterns allowed for download links.
 * The Android app keeps the same list (`ALLOWED_MEDIA_PREFIXES` in AndroidMediaBridge.kt).
 */
export const ALLOWED_SERVER_MEDIA_PATHS: readonly RegExp[] = [
  /^\/api\/media\/[0-9a-f]{32}$/,
  /^\/api\/history-media\/[0-9a-f]{32}$/,
  /^\/api\/agent\/attachment\/[0-9a-f]{32}$/,
  /^\/api\/comment\/attachment\/[0-9a-f]{32}$/,
  /^\/api\/inbox\/attachments\/[0-9a-f]{32}$/,
  /^\/api\/sandbox-media\/[a-z0-9._-]+$/i,
];

/** Safe non-executable MIME types permitted in `data:` URLs (excludes text/html & image/svg+xml). */
const ALLOWED_DATA_URL_MIMES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
  "audio/mp4",
  "audio/aac",
  "audio/ogg",
  "audio/opus",
  "audio/flac",
  "audio/webm",
  "application/pdf",
]);

const DATA_URL_HEADER_RE = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)(?:;[a-z0-9.+-]+=[a-z0-9.+-]+)*(?:;base64)?,/i;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

export interface ResolvedDownloadTarget {
  href: string;
  filename: string;
  /** The file has no name on screen: `filename` only stands in for one. */
  unnamed?: true;
}

/**
 * Validates a media URL against the strict download allowlist and returns `{ href, filename }`,
 * or `null` when the URL is disallowed (caller must hide the download button).
 *
 * Allowed:
 * - Same-origin SWIPEDECK media routes (`/api/media/:id`, `/api/history-media/:id`,
 *   `/api/agent/attachment/:id`, `/api/comment/attachment/:id`, `/api/inbox/attachments/:id`,
 *   `/api/sandbox-media/:id`) -> appends `download=1` without duplication,
 *   preserving existing query params and fragment hash.
 * - Same-origin `blob:` URLs -> returned as-is.
 * - Safe non-executable `data:` URLs (raster images, video, audio, PDF) -> returned as-is.
 *
 * Denied:
 * - `javascript:`, `vbscript:`, `file:`, `data:text/html`, `data:image/svg+xml`,
 *   protocol-relative `//...`, arbitrary external origins, and path traversal (`..`).
 */
export function resolveDownloadTarget(
  rawUrl: string | undefined | null,
  name?: string | null,
  mime?: string | null,
  origin?: string | null,
): ResolvedDownloadTarget | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;

  const lower = trimmed.toLowerCase();

  // Explicit protocol-relative rejection
  if (trimmed.startsWith("//")) return null;

  // blob: URLs (same-origin only)
  if (lower.startsWith("blob:")) {
    if (/\s/.test(trimmed)) return null;
    try {
      const inner = new URL(trimmed.slice(5));
      if (inner.protocol !== "http:" && inner.protocol !== "https:") return null;
      if (origin && origin !== "null" && inner.origin !== origin) return null;
      return { href: trimmed, filename: safeDownloadFilename(name, mime) };
    } catch {
      return null;
    }
  }

  // data: URLs (strictly raster images / video / audio / PDF; never text/html or image/svg+xml)
  if (lower.startsWith("data:")) {
    const match = DATA_URL_HEADER_RE.exec(trimmed);
    if (!match) return null;
    const dataMime = match[1]!.toLowerCase();
    if (!ALLOWED_DATA_URL_MIMES.has(dataMime)) return null;
    return { href: trimmed, filename: safeDownloadFilename(name, mime || dataMime) };
  }

  // Reject any non-http(s) scheme (javascript:, vbscript:, file:, etc.)
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:/i.test(trimmed)) {
    return null;
  }

  const baseOrigin = origin && origin !== "null" ? origin : "https://swipedeck.local";
  let parsed: URL;
  try {
    parsed = new URL(trimmed, baseOrigin);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.origin !== baseOrigin) return null;
  if (parsed.username || parsed.password) return null;

  // Reject raw path traversal in input before normalization could mask it
  const rawPathPart = trimmed.replace(/^https?:\/\/[^/?#]+/i, "").split(/[?#]/)[0] ?? "";
  if (rawPathPart.split("/").some((seg) => /^(?:\.|%2e|%252e){2}$/i.test(seg))) return null;

  if (!ALLOWED_SERVER_MEDIA_PATHS.some((re) => re.test(parsed.pathname))) {
    return null;
  }

  parsed.searchParams.set("download", "1");
  return {
    href: `${parsed.pathname}${parsed.search}${parsed.hash}`,
    filename: safeDownloadFilename(name, mime),
    ...(name?.trim() ? {} : { unnamed: true }),
  };
}
