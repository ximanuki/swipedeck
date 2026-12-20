// Safe server-side storage, validation, cleanup, wire-text formatting, and HTTP delivery
// for unified SwipeDeck attachments (raster images, PDF, text/CSV/YAML, Office OpenXML,
// non-inline SVG, video, audio, and AI/PSD design files).
//
// Security boundaries:
// - User-supplied filenames NEVER enter filesystem paths: stored strictly as `<32-hex-id><ext>`.
// - Directory 0o700, files & index 0o600, atomic temp+rename writes, realpath + isInside verification.
// - Strict allowlist of extension + magic bytes / structure / UTF-8 validation (zero NUL bytes).
// - HTML, JS, XML, ZIP, shell scripts, and executables are unconditionally rejected (415).
// - SVG and all new binary/document categories are NEVER served inline: Content-Disposition: attachment,
//   Content-Security-Policy: default-src 'none'; sandbox, X-Content-Type-Options: nosniff, Cache-Control: no-store.
// - Supports null dir (in-memory only) so tests / demo environments never touch ~/.swipedeck.

import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { extname, join } from "node:path";
import {
  attachmentView,
  CHAT_ATTACH_FORBIDDEN_MIMES,
  CHAT_ATTACH_FORMATS,
  CHAT_ATTACH_ID_RE,
  CHAT_ATTACH_MAX_COUNT,
  CHAT_ATTACH_MAX_FILE_BYTES,
  CHAT_ATTACH_MIME_MAX_LEN,
  formatAttachmentBytes,
  isChatAttachmentKind,
  type AttachmentFormatSpec,
  type ChatAttachment,
  type ChatAttachmentKind,
} from "../shared/agent-chat";

export { attachmentView, formatAttachmentBytes };
import { DispatchError } from "./card-core";
import { writeFileAtomic } from "./inbox";
import type { PdfRenderer } from "./pdf-render";
import { BodyTooLargeError, checkStatePath, isInside, parseRange, readBoundedBytes, SECURITY_HEADERS } from "./security";

export const CHAT_ATTACH_DIR_NAME = "chat-attachments";
export const CHAT_ATTACH_TOTAL_MAX_BYTES = 200 * 1024 * 1024;
export const CHAT_ATTACH_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const CHAT_ATTACH_UNREFERENCED_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const CHAT_ATTACH_UPLOAD_MAX_BODY_BYTES = CHAT_ATTACH_MAX_FILE_BYTES + 2 * 1024 * 1024;

type FormatSpec = AttachmentFormatSpec;

const ALLOWED_FORMATS = CHAT_ATTACH_FORMATS;
const FORBIDDEN_MIMES = CHAT_ATTACH_FORBIDDEN_MIMES;

const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

const OPENXML_REQUIRED_PREFIX: Readonly<Record<string, string>> = {
  ".docx": "word/",
  ".xlsx": "xl/",
  ".pptx": "ppt/",
};

const OPENXML_MAX_ENTRIES = 10_000;
const OPENXML_MAX_SINGLE_UNCOMPRESSED = 256 * 1024 * 1024;
const OPENXML_MAX_TOTAL_UNCOMPRESSED = 512 * 1024 * 1024;
const OPENXML_BOMB_RATIO = 200;
const OPENXML_BOMB_RATIO_THRESHOLD = 1024 * 1024;
const MOV_BOX_TYPES = new Set(["ftyp", "moov", "mdat", "wide", "free"]);

function asciiSlice(bytes: Uint8Array, start: number, len: number): string {
  if (start < 0 || start + len > bytes.byteLength) return "";
  let out = "";
  for (let i = 0; i < len; i++) out += String.fromCharCode(bytes[start + i]!);
  return out;
}

function hasPdfMagic(bytes: Uint8Array): boolean {
  // Require %PDF- at offset 0 (or immediately after a 3-byte UTF-8 BOM) to block HTML/polyglot spoofing.
  const start = bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  return (
    bytes.byteLength >= start + 5 &&
    bytes[start] === 0x25 &&
    bytes[start + 1] === 0x50 &&
    bytes[start + 2] === 0x44 &&
    bytes[start + 3] === 0x46 &&
    bytes[start + 4] === 0x2d
  );
}

function decodeStrictUtf8NoNul(bytes: Uint8Array, label: string): string {
  for (let i = 0; i < bytes.byteLength; i++) {
    if (bytes[i] === 0x00) {
      throw new DispatchError("invalid_file_content", `${label} must not contain NUL bytes`, 415);
    }
  }
  try {
    return UTF8_DECODER.decode(bytes);
  } catch {
    throw new DispatchError("invalid_file_content", `${label} must be valid UTF-8`, 415);
  }
}

/** Strict zero-dep SVG validator: UTF-8 non-binary, reject <!ENTITY (XXE), HTML, or binary spoofs, require root <svg. */
function validateSvgBytes(bytes: Uint8Array): void {
  const raw = decodeStrictUtf8NoNul(bytes, "SVG file");
  const text = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
  if (/<!\s*entity\b/i.test(text)) {
    throw new DispatchError("invalid_file_content", "SVG file must not declare XML entities", 415);
  }

  let i = 0;
  const len = text.length;
  let seenDoctype = false;
  while (i < len) {
    while (i < len && /\s/.test(text[i]!)) i++;
    if (text.startsWith("<?", i)) {
      const end = text.indexOf("?>", i + 2);
      if (end < 0) throw new DispatchError("invalid_file_content", "malformed XML processing instruction in SVG", 415);
      i = end + 2;
      continue;
    }
    if (text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      if (end < 0) throw new DispatchError("invalid_file_content", "unterminated XML comment in SVG", 415);
      i = end + 3;
      continue;
    }
    if (/^<!doctype\b/i.test(text.slice(i, i + 10))) {
      if (seenDoctype) throw new DispatchError("invalid_file_content", "duplicate DOCTYPE in SVG", 415);
      seenDoctype = true;
      const end = text.indexOf(">", i + 9);
      if (end < 0) throw new DispatchError("invalid_file_content", "unterminated DOCTYPE in SVG", 415);
      const decl = text.slice(i, end + 1);
      if (decl.includes("[")) {
        throw new DispatchError("invalid_file_content", "SVG DOCTYPE internal subset is not permitted", 415);
      }
      if (!/^<!doctype\s+svg(?=[\s>])/i.test(decl)) {
        throw new DispatchError("invalid_file_content", "SVG DOCTYPE must declare svg root", 415);
      }
      i = end + 1;
      continue;
    }
    break;
  }

  const rest = text.slice(i);
  if (!/^<svg(?=[\s/>])/i.test(rest)) {
    throw new DispatchError("invalid_file_content", "SVG file must have an <svg> root element", 415);
  }
  const openTagEnd = rest.indexOf(">");
  if (openTagEnd < 4) {
    throw new DispatchError("invalid_file_content", "malformed <svg> root tag", 415);
  }
}

/**
 * Zero-dep OpenXML ZIP verifier (`.docx`, `.xlsx`, `.pptx`):
 * - Verifies local header `PK\x03\x04` and strict EOCD + Central Directory structure without inflating payloads.
 * - Guards against truncated headers, malformed CD offsets, zip bombs, and traversal entry names.
 * - Requires `[Content_Types].xml` AND the format-specific directory (`word/`, `xl/`, `ppt/`),
 *   rejecting generic `.zip` archives renamed to Office extensions.
 */
function validateOpenXmlZip(bytes: Uint8Array, requiredPrefix: string, ext: string): void {
  const len = bytes.byteLength;
  if (len < 30 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    throw new DispatchError("invalid_file_content", `invalid ${ext} archive header`, 415);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory (PK\x05\x06) scanning backwards within max 64 KiB comment window.
  const minEocd = Math.max(0, len - 22 - 65_535);
  let eocdPos = -1;
  for (let p = len - 22; p >= minEocd; p--) {
    if (bytes[p] === 0x50 && bytes[p + 1] === 0x4b && bytes[p + 2] === 0x05 && bytes[p + 3] === 0x06) {
      const commentLen = view.getUint16(p + 20, true);
      if (p + 22 + commentLen === len) {
        eocdPos = p;
        break;
      }
    }
  }
  if (eocdPos < 0) {
    throw new DispatchError("invalid_file_content", `malformed ${ext} archive (missing EOCD)`, 415);
  }

  const diskNum = view.getUint16(eocdPos + 4, true);
  const cdDiskNum = view.getUint16(eocdPos + 6, true);
  const cdEntriesOnDisk = view.getUint16(eocdPos + 8, true);
  const cdEntryCount = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);

  if (
    diskNum !== 0 ||
    cdDiskNum !== 0 ||
    cdEntriesOnDisk !== cdEntryCount ||
    cdEntryCount === 0 ||
    cdEntryCount === 0xffff ||
    cdEntryCount > OPENXML_MAX_ENTRIES ||
    cdSize === 0 ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff ||
    cdOffset >= eocdPos ||
    cdOffset + cdSize > eocdPos
  ) {
    throw new DispatchError("invalid_file_content", `malformed ${ext} central directory`, 415);
  }

  const cdEnd = cdOffset + cdSize;
  let pos = cdOffset;
  let totalUncompressed = 0;
  let hasContentTypes = false;
  let hasRequiredPart = false;

  for (let idx = 0; idx < cdEntryCount; idx++) {
    if (pos + 46 > cdEnd) {
      throw new DispatchError("invalid_file_content", `truncated ${ext} central directory entry`, 415);
    }
    if (
      bytes[pos] !== 0x50 ||
      bytes[pos + 1] !== 0x4b ||
      bytes[pos + 2] !== 0x01 ||
      bytes[pos + 3] !== 0x02
    ) {
      throw new DispatchError("invalid_file_content", `invalid ${ext} central directory signature`, 415);
    }

    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff ||
      nameLen === 0 ||
      pos + 46 + nameLen + extraLen + commentLen > cdEnd
    ) {
      throw new DispatchError("invalid_file_content", `malformed ${ext} entry metadata`, 415);
    }

    // Verify local file header signature at referenced offset without decompressing payload.
    if (
      localHeaderOffset + 30 > cdOffset ||
      bytes[localHeaderOffset] !== 0x50 ||
      bytes[localHeaderOffset + 1] !== 0x4b ||
      bytes[localHeaderOffset + 2] !== 0x03 ||
      bytes[localHeaderOffset + 3] !== 0x04
    ) {
      throw new DispatchError("invalid_file_content", `invalid ${ext} local file header`, 415);
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    if (localNameLen !== nameLen || localHeaderOffset + 30 + localNameLen + localExtraLen > cdOffset) {
      throw new DispatchError("invalid_file_content", `truncated or mismatched ${ext} local file header`, 415);
    }
    // Cross-check exact local vs central directory filename bytes to block archive parser differentials.
    for (let k = 0; k < nameLen; k++) {
      if (bytes[localHeaderOffset + 30 + k] !== bytes[pos + 46 + k]) {
        throw new DispatchError("invalid_file_content", `mismatched ${ext} local vs central directory entry name`, 415);
      }
    }

    // Decompression bomb guard (checks declared sizes without inflating payloads).
    if (
      uncompressedSize > OPENXML_MAX_SINGLE_UNCOMPRESSED ||
      totalUncompressed + uncompressedSize > OPENXML_MAX_TOTAL_UNCOMPRESSED ||
      (uncompressedSize > OPENXML_BOMB_RATIO_THRESHOLD &&
        (compressedSize === 0 || uncompressedSize / compressedSize > OPENXML_BOMB_RATIO))
    ) {
      throw new DispatchError("invalid_file_content", `${ext} archive exceeds safe expansion bounds`, 415);
    }
    totalUncompressed += uncompressedSize;

    const nameBytes = bytes.subarray(pos + 46, pos + 46 + nameLen);
    const name = decodeStrictUtf8NoNul(nameBytes, `${ext} entry name`);
    if (
      name.startsWith("/") ||
      name.startsWith("\\") ||
      /^[A-Za-z]:/.test(name) ||
      name.split(/[\\/]/).includes("..")
    ) {
      throw new DispatchError("invalid_file_content", `unsafe entry path in ${ext} archive`, 415);
    }
    if (name === "[Content_Types].xml") hasContentTypes = true;
    if (name.startsWith(requiredPrefix) && name.length > requiredPrefix.length) hasRequiredPart = true;

    pos += 46 + nameLen + extraLen + commentLen;
  }

  if (pos !== cdEnd) {
    throw new DispatchError("invalid_file_content", `corrupt ${ext} central directory length`, 415);
  }
  if (!hasContentTypes || !hasRequiredPart) {
    throw new DispatchError("invalid_file_content", `archive is not a valid ${ext} OpenXML document`, 415);
  }
}

function validateIsoBmff(bytes: Uint8Array, allowedBoxes: ReadonlySet<string>, label: string): void {
  if (bytes.byteLength < 8) {
    throw new DispatchError("invalid_file_content", `invalid ${label} file`, 415);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const boxSize = view.getUint32(0, false);
  const boxType = asciiSlice(bytes, 4, 4);
  if (!allowedBoxes.has(boxType)) {
    throw new DispatchError("invalid_file_content", `invalid ${label} container header`, 415);
  }
  if (boxType === "ftyp") {
    if (bytes.byteLength < 12 || (boxSize !== 0 && (boxSize < 12 || boxSize > bytes.byteLength))) {
      throw new DispatchError("invalid_file_content", `invalid ${label} ftyp box`, 415);
    }
  } else if (boxSize !== 0 && boxSize !== 1 && (boxSize < 8 || boxSize > bytes.byteLength)) {
    throw new DispatchError("invalid_file_content", `invalid ${label} box size`, 415);
  }
}

function validateWebm(bytes: Uint8Array): void {
  if (
    bytes.byteLength < 12 ||
    bytes[0] !== 0x1a ||
    bytes[1] !== 0x45 ||
    bytes[2] !== 0xdf ||
    bytes[3] !== 0xa3
  ) {
    throw new DispatchError("invalid_file_content", "invalid WebM EBML header", 415);
  }
  const scanLimit = Math.min(bytes.byteLength, 4096);
  let hasWebm = false;
  for (let i = 4; i <= scanLimit - 4; i++) {
    if (
      bytes[i] === 0x77 &&
      bytes[i + 1] === 0x65 &&
      bytes[i + 2] === 0x62 &&
      bytes[i + 3] === 0x6d
    ) {
      hasWebm = true;
      break;
    }
  }
  if (!hasWebm) {
    throw new DispatchError("invalid_file_content", "EBML container is missing WebM DocType", 415);
  }
}

function validateMp3(bytes: Uint8Array): void {
  const isId3 =
    bytes.byteLength >= 10 &&
    bytes[0] === 0x49 &&
    bytes[1] === 0x44 &&
    bytes[2] === 0x33 &&
    bytes[3]! < 0xff &&
    bytes[4]! < 0xff &&
    (bytes[6]! & 0x80) === 0 &&
    (bytes[7]! & 0x80) === 0 &&
    (bytes[8]! & 0x80) === 0 &&
    (bytes[9]! & 0x80) === 0;
  if (isId3) return;

  const isFrameSync =
    bytes.byteLength >= 4 &&
    bytes[0] === 0xff &&
    (bytes[1]! & 0xe0) === 0xe0 &&
    (bytes[1]! & 0x18) !== 0x08 &&
    (bytes[1]! & 0x06) !== 0x00 &&
    (bytes[2]! & 0xf0) !== 0xf0 &&
    (bytes[2]! & 0x0c) !== 0x0c;
  if (!isFrameSync) {
    throw new DispatchError("invalid_file_content", "invalid MP3 audio file", 415);
  }
}

function validateWav(bytes: Uint8Array): void {
  if (bytes.byteLength < 12 || asciiSlice(bytes, 0, 4) !== "RIFF" || asciiSlice(bytes, 8, 4) !== "WAVE") {
    throw new DispatchError("invalid_file_content", "invalid WAV audio file", 415);
  }
}

function validateAi(bytes: Uint8Array): void {
  if (hasPdfMagic(bytes)) return;
  if (bytes.byteLength >= 11 && asciiSlice(bytes, 0, 11) === "%!PS-Adobe-") return;
  throw new DispatchError("invalid_file_content", "invalid Illustrator (.ai) file", 415);
}

function validatePsd(bytes: Uint8Array): void {
  if (bytes.byteLength < 6 || asciiSlice(bytes, 0, 4) !== "8BPS") {
    throw new DispatchError("invalid_file_content", "invalid Photoshop (.psd) file", 415);
  }
  const version = (bytes[4]! << 8) | bytes[5]!;
  if (version !== 1 && version !== 2) {
    throw new DispatchError("invalid_file_content", "unsupported Photoshop (.psd) version", 415);
  }
}

export interface StoredChatAttachment {
  id: string;
  name: string;
  mime: string;
  kind: ChatAttachmentKind;
  ext: string;
  size: number;
  createdAt: number;
  lastAccessedAt: number;
  referenced: boolean;
}

export interface ResolvedChatAttachment extends StoredChatAttachment {
  /** Canonical absolute filesystem path (null only for pure in-memory test stores). */
  realPath: string | null;
  /** In-memory bytes when store is memory-only. */
  memoryBytes?: Uint8Array;
}

export type AttachmentResolveFailure = "not_found" | "missing" | "forbidden" | "too_large" | "invalid_content";

export type AttachmentResolveResult =
  | { ok: true; attachment: ResolvedChatAttachment }
  | { ok: false; reason: AttachmentResolveFailure };

export interface AttachmentResolver {
  resolve(id: string): ResolvedChatAttachment | null;
  resolveDetailed?(id: string): AttachmentResolveResult;
}

export interface ChatAttachmentStoreOptions {
  dir: string | null;
  totalMaxBytes?: number;
  maxAgeMs?: number;
  unreferencedMaxAgeMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

/** Ensures a string contains no unpaired UTF-16 surrogates (ES2024 toWellFormed with pure fallback). */
function toWellFormedUtf16(s: string): string {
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

/** Sanitizes a user-supplied filename for UI display only (never used for filesystem paths). */
export function sanitizeAttachmentName(rawName: string, fallbackExt: string): string {
  const leaf = String(rawName ?? "")
    .split(/[\\/]/)
    .pop() ?? "";
  const cleaned = toWellFormedUtf16(
    leaf
      .replace(/[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "")
      .replace(/\s+/g, " ")
      .replace(/^\.+/, "")
      .trim(),
  );
  if (!cleaned) return `attachment${fallbackExt}`;
  if (cleaned.length <= 120) return cleaned;
  const ext = toWellFormedUtf16(extname(cleaned).slice(0, 12));
  let stem = cleaned.slice(0, Math.max(1, 120 - ext.length));
  // Strip any trailing unpaired UTF-16 high surrogate left by code-unit slicing so encodeURIComponent never throws.
  if (stem.length > 0) {
    const last = stem.charCodeAt(stem.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      stem = stem.slice(0, -1);
    }
  }
  const safeStem = toWellFormedUtf16(stem) || "attachment";
  return toWellFormedUtf16(`${safeStem}${ext}`);
}

/** Validates file extension, declared MIME, size limit, and magic bytes / strict UTF-8 content. */
export function validateAttachmentUpload(input: {
  fileName: string;
  declaredMime?: string;
  bytes: Uint8Array;
}): { spec: FormatSpec; safeName: string } {
  const rawMime = String(input.declaredMime ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (rawMime && FORBIDDEN_MIMES.has(rawMime)) {
    throw new DispatchError("unsupported_media_type", "unsupported file type", 415);
  }
  const bytes = input.bytes;
  if (bytes.byteLength === 0) {
    throw new DispatchError("empty_file", "file is empty", 400);
  }
  const rawLeaf = String(input.fileName ?? "").split(/[\\/]/).pop() ?? "";
  const ext = extname(rawLeaf).toLowerCase();
  const spec = ALLOWED_FORMATS[ext];
  if (!spec) {
    throw new DispatchError("unsupported_media_type", "unsupported file extension", 415);
  }
  if (rawMime && rawMime !== "application/octet-stream" && !spec.acceptedClientMimes.includes(rawMime)) {
    throw new DispatchError("unsupported_media_type", "file MIME does not match extension", 415);
  }
  if (bytes.byteLength > spec.maxBytes) {
    throw new DispatchError("too_large", "file exceeds maximum allowed size", 413);
  }

  if (spec.ext === ".png") {
    if (bytes.byteLength < PNG_MAGIC.byteLength || !PNG_MAGIC.every((b, i) => bytes[i] === b)) {
      throw new DispatchError("invalid_file_content", "invalid PNG file", 415);
    }
  } else if (spec.ext === ".jpg") {
    if (bytes.byteLength < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
      throw new DispatchError("invalid_file_content", "invalid JPEG file", 415);
    }
  } else if (spec.ext === ".webp") {
    const isRiff = bytes.byteLength >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
    const isWebp = bytes.byteLength >= 12 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
    if (!isRiff || !isWebp) {
      throw new DispatchError("invalid_file_content", "invalid WebP file", 415);
    }
  } else if (spec.ext === ".pdf") {
    if (!hasPdfMagic(bytes)) {
      throw new DispatchError("invalid_file_content", "invalid PDF file", 415);
    }
  } else if (spec.kind === "text") {
    decodeStrictUtf8NoNul(bytes, "text file");
  } else if (spec.kind === "svg") {
    validateSvgBytes(bytes);
  } else if (spec.kind === "office") {
    const requiredPrefix = OPENXML_REQUIRED_PREFIX[spec.ext];
    if (!requiredPrefix) {
      throw new DispatchError("unsupported_media_type", "unsupported office extension", 415);
    }
    validateOpenXmlZip(bytes, requiredPrefix, spec.ext);
  } else if (spec.ext === ".mp4") {
    validateIsoBmff(bytes, new Set(["ftyp"]), "MP4");
  } else if (spec.ext === ".mov") {
    validateIsoBmff(bytes, MOV_BOX_TYPES, "MOV");
  } else if (spec.ext === ".webm") {
    validateWebm(bytes);
  } else if (spec.ext === ".mp3") {
    validateMp3(bytes);
  } else if (spec.ext === ".m4a") {
    validateIsoBmff(bytes, new Set(["ftyp"]), "M4A");
  } else if (spec.ext === ".wav") {
    validateWav(bytes);
  } else if (spec.ext === ".ai") {
    validateAi(bytes);
  } else if (spec.ext === ".psd") {
    validatePsd(bytes);
  }

  return { spec, safeName: sanitizeAttachmentName(rawLeaf, spec.ext) };
}

/** Strictly validates an optional `attachmentIds` array (32-hex IDs, unique, capped at CHAT_ATTACH_MAX_COUNT). */
export function parseAttachmentIds(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new DispatchError("bad_attachments", "attachmentIds must be an array", 400);
  if (value.length > CHAT_ATTACH_MAX_COUNT) {
    throw new DispatchError("too_many_attachments", `at most ${CHAT_ATTACH_MAX_COUNT} attachments per message`, 400);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !CHAT_ATTACH_ID_RE.test(entry) || seen.has(entry)) {
      throw new DispatchError("bad_attachments", "invalid attachment id", 400);
    }
    seen.add(entry);
    out.push(entry);
  }
  return out;
}

/** Resolves validated attachment IDs against the store; throws 400 when missing, expired, or unavailable. */
export function resolveAttachmentIds(
  ids: readonly string[],
  store: ChatAttachmentStore | null,
): ResolvedChatAttachment[] {
  if (ids.length === 0) return [];
  if (!store) throw new DispatchError("attachments_unavailable", "attachments unavailable", 400);
  const resolved: ResolvedChatAttachment[] = [];
  for (const attId of ids) {
    const item = store.resolve(attId);
    if (!item) throw new DispatchError("unknown_attachment", "attachment not found or expired", 400);
    resolved.push(item);
  }
  return resolved;
}

/** True when an existing message's attachment list has the exact same IDs in the same order. */
export function sameAttachmentIds(prev: readonly ChatAttachment[] | undefined, ids: readonly string[]): boolean {
  const existing = prev?.map((a) => a.id) ?? [];
  return existing.length === ids.length && existing.every((v, i) => v === ids[i]);
}

/** Validates and sanitizes an untrusted attachment metadata array (e.g. from persisted JSON). Never keeps paths. */
export function sanitizeAttachmentList(
  raw: unknown,
  maxCount = CHAT_ATTACH_MAX_COUNT,
  rewriteBaseUrl?: "/api/comment/attachment" | "/api/inbox/attachments" | "/api/agent/attachment",
): ChatAttachment[] {
  if (!Array.isArray(raw)) return [];
  const limit = Math.max(0, Math.floor(maxCount));
  const out: ChatAttachment[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (out.length >= limit) break;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const r = entry as Record<string, unknown>;
    if (typeof r.id !== "string" || !CHAT_ATTACH_ID_RE.test(r.id) || seen.has(r.id)) continue;
    if (typeof r.name !== "string" || r.name.length === 0 || r.name.length > 160) continue;
    if (typeof r.mime !== "string" || r.mime.length === 0 || r.mime.length > CHAT_ATTACH_MIME_MAX_LEN) continue;
    if (!isChatAttachmentKind(r.kind)) continue;
    if (typeof r.size !== "number" || !Number.isInteger(r.size) || r.size <= 0) continue;
    const allowedAgentUrl = `/api/agent/attachment/${r.id}`;
    const allowedCommentUrl = `/api/comment/attachment/${r.id}`;
    const allowedInboxUrl = `/api/inbox/attachments/${r.id}`;
    const url =
      r.url === allowedInboxUrl
        ? allowedInboxUrl
        : r.url === allowedCommentUrl
          ? allowedCommentUrl
          : r.url === allowedAgentUrl || r.url === undefined
            ? allowedAgentUrl
            : null;
    if (!url) continue;
    seen.add(r.id);
    out.push({
      id: r.id,
      name: sanitizeAttachmentName(r.name, ""),
      mime: r.mime,
      kind: r.kind,
      size: r.size,
      url: rewriteBaseUrl ? `${rewriteBaseUrl}/${r.id}` : url,
    });
  }
  return out;
}

/** Formats the `[添付ファイル]` block for Orca handoff / chat wire text (with local paths for `read_file`). */
export function formatAttachmentWireBlock(resolved: readonly ResolvedChatAttachment[]): string {
  if (!resolved.length) return "";
  const lines = resolved.map((a) => {
    const loc = a.realPath ?? `attachment:${a.id}${a.ext}`;
    return `- ${a.name} (${a.mime}, ${formatAttachmentBytes(a.size)}): ${loc}`;
  });
  return `[添付ファイル]\n${lines.join("\n")}`;
}

/** Builds the server-only wire text sent to Orca Bot (clean user text + local attachment paths). */
export function buildWireText(userText: string, resolved: readonly ResolvedChatAttachment[]): string {
  if (!resolved.length) return userText;
  const block = formatAttachmentWireBlock(resolved);
  return userText ? `${userText}\n\n${block}` : block;
}

/** Strips any `[添付ファイル]...` wire suffix from an Orca preview string so local paths never reach UI. */
export function stripWireAttachmentBlock(preview: string): string {
  const idx = preview.indexOf("[添付ファイル]");
  if (idx < 0) return preview;
  return preview.slice(0, idx).trim();
}

function contentDispositionAttachment(fileName: string): string {
  const wellFormed = toWellFormedUtf16(fileName);
  const ascii = wellFormed
    .replace(/[^\x20-\x7E]/g, "_")
    .replace(/["\\;/]/g, "_")
    .trim() || "attachment";
  const encoded = encodeURIComponent(wellFormed).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function isStoredRecord(v: unknown): v is StoredChatAttachment {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    CHAT_ATTACH_ID_RE.test(r.id) &&
    typeof r.name === "string" &&
    r.name.length > 0 &&
    r.name.length <= 160 &&
    typeof r.mime === "string" &&
    r.mime.length > 0 &&
    r.mime.length <= CHAT_ATTACH_MIME_MAX_LEN &&
    isChatAttachmentKind(r.kind) &&
    typeof r.ext === "string" &&
    Object.prototype.hasOwnProperty.call(ALLOWED_FORMATS, r.ext) &&
    typeof r.size === "number" &&
    Number.isInteger(r.size) &&
    r.size > 0 &&
    typeof r.createdAt === "number" &&
    Number.isFinite(r.createdAt) &&
    typeof r.lastAccessedAt === "number" &&
    Number.isFinite(r.lastAccessedAt) &&
    typeof r.referenced === "boolean"
  );
}

export class ChatAttachmentStore {
  private readonly dir: string | null;
  private realDir: string | null = null;
  private readonly totalMaxBytes: number;
  private readonly maxAgeMs: number;
  private readonly unreferencedMaxAgeMs: number;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;
  private readonly items = new Map<string, StoredChatAttachment>();
  private readonly memoryBytes = new Map<string, Uint8Array>();

  constructor(opts: ChatAttachmentStoreOptions) {
    this.totalMaxBytes = opts.totalMaxBytes ?? CHAT_ATTACH_TOTAL_MAX_BYTES;
    this.maxAgeMs = opts.maxAgeMs ?? CHAT_ATTACH_MAX_AGE_MS;
    this.unreferencedMaxAgeMs = opts.unreferencedMaxAgeMs ?? CHAT_ATTACH_UNREFERENCED_MAX_AGE_MS;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
    this.dir = opts.dir === null ? null : checkStatePath(opts.dir, "chat attachments");
    if (this.dir) {
      this.ensureDir();
      this.loadIndex();
    }
  }

  private ensureDir(): string {
    if (!this.dir) throw new Error("memory-only attachment store");
    if (!existsSync(this.dir)) {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    }
    const st = lstatSync(this.dir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new DispatchError("attachment_storage", "attachment directory is invalid", 503);
    }
    if ((st.mode & 0o077) !== 0) {
      chmodSync(this.dir, 0o700);
    }
    this.realDir = realpathSync(this.dir);
    return this.realDir;
  }

  private indexPath(): string {
    return join(this.ensureDir(), "index.json");
  }

  private loadIndex(): void {
    const idxPath = this.indexPath();
    if (!existsSync(idxPath)) return;
    try {
      const st = lstatSync(idxPath);
      if (st.isSymbolicLink() || !st.isFile()) return;
      const parsed = JSON.parse(readFileSync(idxPath, "utf8")) as { v?: unknown; items?: unknown };
      if (parsed?.v !== 1 || !Array.isArray(parsed.items)) return;
      const realDir = this.realDir!;
      for (const raw of parsed.items) {
        if (!isStoredRecord(raw)) continue;
        const diskPath = join(realDir, `${raw.id}${raw.ext}`);
        try {
          const fst = lstatSync(diskPath);
          if (fst.isSymbolicLink() || !fst.isFile()) continue;
          const real = realpathSync(diskPath);
          if (!isInside(real, realDir)) continue;
          this.items.set(raw.id, { ...raw, name: sanitizeAttachmentName(raw.name, raw.ext), size: fst.size });
        } catch {
          /* skip missing file */
        }
      }
    } catch {
      this.log("[chat-attachments] failed to read index; starting empty");
    }
  }

  private persistIndex(): void {
    if (!this.dir) return;
    const idxPath = this.indexPath();
    writeFileAtomic(idxPath, JSON.stringify({ v: 1, items: [...this.items.values()] }) + "\n");
  }

  private removeEntry(id: string): void {
    const entry = this.items.get(id);
    if (!entry) return;
    this.items.delete(id);
    this.memoryBytes.delete(id);
    if (this.dir && this.realDir) {
      const candidate = join(this.realDir, `${entry.id}${entry.ext}`);
      try {
        const st = lstatSync(candidate);
        if (!st.isSymbolicLink() && st.isFile()) {
          const real = realpathSync(candidate);
          if (isInside(real, this.realDir)) rmSync(real, { force: true });
        }
      } catch {
        /* already gone */
      }
    }
  }

  get totalBytes(): number {
    let sum = 0;
    for (const item of this.items.values()) sum += item.size;
    return sum;
  }

  get count(): number {
    return this.items.size;
  }

  /** Removes expired attachments and enforces total storage budget via LRU eviction. */
  prune(reserveBytes = 0): number {
    const now = this.now();
    let removed = 0;
    for (const [id, item] of [...this.items]) {
      const age = now - item.createdAt;
      const expired = item.referenced ? age > this.maxAgeMs : age > this.unreferencedMaxAgeMs;
      if (expired) {
        this.removeEntry(id);
        removed++;
      }
    }

    if (this.totalBytes + reserveBytes > this.totalMaxBytes) {
      // Evict unreferenced entries first (oldest first), then oldest-accessed referenced entries.
      const candidates = [...this.items.values()].sort((a, b) => {
        if (a.referenced !== b.referenced) return a.referenced ? 1 : -1;
        return a.lastAccessedAt - b.lastAccessedAt;
      });
      for (const item of candidates) {
        if (this.totalBytes + reserveBytes <= this.totalMaxBytes) break;
        this.removeEntry(item.id);
        removed++;
      }
    }

    if (removed > 0) this.persistIndex();
    return removed;
  }

  /** Validates and stores an uploaded file, returning safe public attachment metadata. */
  save(
    input: { fileName: string; declaredMime?: string; bytes: Uint8Array },
    baseUrl = "/api/agent/attachment",
  ): ChatAttachment {
    const { spec, safeName } = validateAttachmentUpload(input);
    if (input.bytes.byteLength > this.totalMaxBytes) {
      throw new DispatchError("storage_quota", "file exceeds attachment storage quota", 413);
    }
    this.prune(input.bytes.byteLength);
    if (this.totalBytes + input.bytes.byteLength > this.totalMaxBytes) {
      throw new DispatchError("storage_quota", "attachment storage quota exceeded", 413);
    }

    const id = randomBytes(16).toString("hex");
    const ts = this.now();
    const record: StoredChatAttachment = {
      id,
      name: safeName,
      mime: spec.mime,
      kind: spec.kind,
      ext: spec.ext,
      size: input.bytes.byteLength,
      createdAt: ts,
      lastAccessedAt: ts,
      referenced: false,
    };

    if (this.dir) {
      const realDir = this.ensureDir();
      const target = join(realDir, `${id}${spec.ext}`);
      const tmp = join(realDir, `.${id}.${randomBytes(4).toString("hex")}.tmp`);
      try {
        writeFileSync(tmp, input.bytes, { mode: 0o600, flag: "wx" });
        chmodSync(tmp, 0o600);
        renameSync(tmp, target);
      } catch (e) {
        rmSync(tmp, { force: true });
        throw e;
      }
      this.items.set(id, record);
      this.persistIndex();
    } else {
      this.items.set(id, record);
      this.memoryBytes.set(id, new Uint8Array(input.bytes));
    }

    return attachmentView(record, baseUrl);
  }

  /** Marks attachment IDs as referenced by a sent message so unreferenced cleanup spares them. */
  markReferenced(ids: readonly string[]): void {
    let changed = false;
    const ts = this.now();
    for (const id of ids) {
      const entry = this.items.get(id);
      if (entry) {
        entry.referenced = true;
        entry.lastAccessedAt = ts;
        changed = true;
      }
    }
    if (changed) this.persistIndex();
  }

  /** Re-validates ID + on-disk canonical path inside chat-attachments/ before returning metadata. */
  resolveDetailed(id: string): AttachmentResolveResult {
    if (!CHAT_ATTACH_ID_RE.test(id)) return { ok: false, reason: "not_found" };
    const entry = this.items.get(id);
    if (!entry) return { ok: false, reason: "not_found" };

    if (!this.dir) {
      const bytes = this.memoryBytes.get(id);
      if (!bytes) return { ok: false, reason: "missing" };
      entry.lastAccessedAt = this.now();
      return { ok: true, attachment: { ...entry, realPath: null, memoryBytes: bytes } };
    }

    const realDir = this.realDir ?? this.ensureDir();
    const candidate = join(realDir, `${entry.id}${entry.ext}`);
    try {
      const lst = lstatSync(candidate);
      if (lst.isSymbolicLink() || !lst.isFile()) return { ok: false, reason: "not_found" };
      const real = realpathSync(candidate);
      if (!isInside(real, realDir)) return { ok: false, reason: "not_found" };
      const st = statSync(real);
      if (!st.isFile()) return { ok: false, reason: "not_found" };
      entry.lastAccessedAt = this.now();
      return { ok: true, attachment: { ...entry, size: st.size, realPath: real } };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") return { ok: false, reason: "missing" };
      if (code === "EACCES" || code === "EPERM") return { ok: false, reason: "forbidden" };
      return { ok: false, reason: "missing" };
    }
  }

  /** Re-validates ID + on-disk canonical path inside chat-attachments/ before returning metadata. */
  resolve(id: string): ResolvedChatAttachment | null {
    const res = this.resolveDetailed(id);
    return res.ok ? res.attachment : null;
  }
}

function jsonResp(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS },
  });
}

function failResp(status: number, code: string, error: string): Response {
  return jsonResp({ ok: false, code, error }, status);
}

/** Handles `POST /api/agent/attachment` or `POST /api/comment/attachment` (`multipart/form-data` with field `file`). */
export async function handleAttachmentUpload(
  req: Request,
  store: ChatAttachmentStore,
  baseUrl = "/api/agent/attachment",
): Promise<Response> {
  const rawCt = req.headers.get("content-type") ?? "";
  if (!rawCt.toLowerCase().startsWith("multipart/form-data")) {
    throw new DispatchError("content_type", "Content-Type must be multipart/form-data", 415);
  }
  const contentLen = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLen) && contentLen > CHAT_ATTACH_UPLOAD_MAX_BODY_BYTES) {
    throw new DispatchError("too_large", "upload exceeds maximum allowed size", 413);
  }

  let form: FormData;
  try {
    if (!req.headers.has("content-length")) {
      const bounded = await readBoundedBytes(req, CHAT_ATTACH_UPLOAD_MAX_BODY_BYTES);
      form = await new Response(new Uint8Array(bounded), { headers: { "content-type": rawCt } }).formData();
    } else {
      form = await req.formData();
    }
  } catch (e) {
    if (e instanceof BodyTooLargeError) {
      throw new DispatchError("too_large", "upload exceeds maximum allowed size", 413);
    }
    throw new DispatchError("bad_multipart", "invalid multipart/form-data payload", 400);
  }
  const field = form.get("file");
  if (!field || typeof field === "string") {
    throw new DispatchError("missing_file", "multipart field 'file' is required", 400);
  }
  const file = field as File;
  if (file.size === 0) {
    throw new DispatchError("empty_file", "file is empty", 400);
  }
  if (file.size > CHAT_ATTACH_MAX_FILE_BYTES) {
    throw new DispatchError("too_large", "file exceeds maximum allowed size", 413);
  }
  // Reject disallowed types and per-category oversized files BEFORE allocating full buffers or writing to disk.
  const rawMime = String(file.type ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (rawMime && FORBIDDEN_MIMES.has(rawMime)) {
    throw new DispatchError("unsupported_media_type", "unsupported file type", 415);
  }
  const rawLeaf = String(file.name || "attachment").split(/[\\/]/).pop() ?? "";
  const preSpec = ALLOWED_FORMATS[extname(rawLeaf).toLowerCase()];
  if (!preSpec) {
    throw new DispatchError("unsupported_media_type", "unsupported file extension", 415);
  }
  if (file.size > preSpec.maxBytes) {
    throw new DispatchError("too_large", "file exceeds maximum allowed size", 413);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const attachment = store.save(
    {
      fileName: file.name || "attachment",
      declaredMime: file.type,
      bytes,
    },
    baseUrl,
  );
  return jsonResp({ ok: true, attachment }, 201);
}

function attachmentFailureResponse(reason: AttachmentResolveFailure): Response {
  switch (reason) {
    case "missing":
      return failResp(404, "file_missing", "attachment file not found");
    case "forbidden":
      return failResp(403, "access_denied", "attachment access is restricted");
    case "too_large":
      return failResp(413, "too_large", "attachment exceeds maximum allowed size");
    case "invalid_content":
      return failResp(415, "invalid_content", "attachment cannot be served in this format");
    case "not_found":
    default:
      return failResp(404, "not_found", "unknown attachment id");
  }
}

/** Serves `GET/HEAD /api/agent/attachment/:id` (or comment / inbox attachment) with strict non-executing headers. */
export function serveChatAttachment(
  id: string,
  req: Request,
  store: AttachmentResolver,
  opts: { cacheControl?: string } = {},
): Response {
  let resolved: ResolvedChatAttachment;
  if (store.resolveDetailed) {
    const result = store.resolveDetailed(id);
    if (!result.ok) return attachmentFailureResponse(result.reason);
    resolved = result.attachment;
  } else {
    const item = store.resolve(id);
    if (!item) return failResp(404, "not_found", "unknown attachment id");
    resolved = item;
  }

  const isPdf = resolved.kind === "pdf";
  const isText = resolved.kind === "text";
  const isRasterImage = resolved.kind === "image" && resolved.ext !== ".svg" && resolved.mime !== "image/svg+xml";
  // All non-raster, non-PDF categories (text, office, svg, video, audio, design) are forced attachments.
  const forceDownload = !isRasterImage && !isPdf;
  // New binary/document/SVG categories always enforce Cache-Control: no-store.
  const strictNoStore = !isRasterImage && !isPdf && !isText;
  const headers: Record<string, string> = {
    "Content-Type": isText ? "text/plain; charset=utf-8" : resolved.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": strictNoStore ? "no-store" : (opts.cacheControl ?? "private, max-age=600"),
    "Content-Security-Policy": isPdf
      ? "default-src 'none'; object-src 'self'; frame-ancestors 'none'"
      : "default-src 'none'; sandbox",
    "Content-Disposition": forceDownload ? contentDispositionAttachment(resolved.name) : "inline",
    ...SECURITY_HEADERS,
  };

  const range = parseRange(req.headers.get("range"), resolved.size);
  if (range === "unsatisfiable") {
    return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${resolved.size}` } });
  }

  if (resolved.realPath) {
    const file = Bun.file(resolved.realPath);
    if (range) {
      const len = range.end - range.start + 1;
      const rangeHeaders = {
        ...headers,
        "Content-Range": `bytes ${range.start}-${range.end}/${resolved.size}`,
        "Content-Length": String(len),
      };
      if (req.method === "HEAD") return new Response(null, { status: 206, headers: rangeHeaders });
      return new Response(file.slice(range.start, range.end + 1), { status: 206, headers: rangeHeaders });
    }
    const fullHeaders = { ...headers, "Content-Length": String(resolved.size) };
    if (req.method === "HEAD") return new Response(null, { status: 200, headers: fullHeaders });
    return new Response(file, { headers: fullHeaders });
  }

  const mem = resolved.memoryBytes ?? new Uint8Array(0);
  if (range) {
    const slice = mem.slice(range.start, range.end + 1);
    const rangeHeaders = {
      ...headers,
      "Content-Range": `bytes ${range.start}-${range.end}/${resolved.size}`,
      "Content-Length": String(slice.byteLength),
    };
    if (req.method === "HEAD") return new Response(null, { status: 206, headers: rangeHeaders });
    return new Response(slice, { status: 206, headers: rangeHeaders });
  }
  const fullHeaders = { ...headers, "Content-Length": String(mem.byteLength) };
  if (req.method === "HEAD") return new Response(null, { status: 200, headers: fullHeaders });
  return new Response(new Uint8Array(mem), { headers: fullHeaders });
}

/** Serves `GET/HEAD /api/agent/attachment/:id/pdf` metadata using the zero-dep PdfRenderer. */
export async function serveChatAttachmentPdfInfo(
  id: string,
  req: Request,
  store: AttachmentResolver,
  pdfRenderer: PdfRenderer,
): Promise<Response> {
  const resolved = store.resolve(id);
  if (!resolved || resolved.kind !== "pdf") return failResp(404, "not_found", "unknown pdf attachment id");
  const info = resolved.realPath
    ? await pdfRenderer.getInfo(resolved.realPath)
    : { ok: true as const, pages: 0, totalPages: 0, truncated: false, renderer: "none" as const };
  const body = JSON.stringify(info);
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, max-age=300",
    "Content-Length": String(Buffer.byteLength(body)),
    ...SECURITY_HEADERS,
  };
  if (req.method === "HEAD") return new Response(null, { status: 200, headers });
  return new Response(body, { status: 200, headers });
}

/** Serves `GET/HEAD /api/agent/attachment/:id/pdf/page/:n` PNG page via the zero-dep PdfRenderer. */
export async function serveChatAttachmentPdfPage(
  id: string,
  pageParam: string,
  url: URL,
  req: Request,
  store: AttachmentResolver,
  pdfRenderer: PdfRenderer,
): Promise<Response> {
  const resolved = store.resolve(id);
  if (!resolved || resolved.kind !== "pdf") return failResp(404, "not_found", "unknown pdf attachment id");
  if (!/^[1-9]\d*$/.test(pageParam)) return failResp(404, "not_found", "invalid pdf page number");
  if (!resolved.realPath) return failResp(503, "none", "PDF renderer unavailable");
  const page = Number(pageParam);
  const variant = url.searchParams.get("thumb") === "1" ? "thumb" : "full";
  const res = await pdfRenderer.renderPage(resolved.realPath, page, variant);
  if (!res.ok) return failResp(res.status, res.code, res.message);
  const headers: Record<string, string> = {
    "Content-Type": "image/png",
    "Cache-Control": "private, max-age=600",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Disposition": "inline",
    "Content-Length": String(res.png.byteLength),
    ...SECURITY_HEADERS,
  };
  if (req.method === "HEAD") return new Response(null, { status: 200, headers });
  return new Response(res.png, { status: 200, headers });
}
