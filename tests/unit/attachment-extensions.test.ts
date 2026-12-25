import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, SERVER_MAX_REQUEST_BODY_BYTES } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";
import {
  CHAT_ATTACH_UPLOAD_MAX_BODY_BYTES,
  ChatAttachmentStore,
  handleAttachmentUpload,
  sanitizeAttachmentList,
  sanitizeAttachmentName,
  serveChatAttachment,
  validateAttachmentUpload,
} from "../../src/server/chat-attachments";
import { ChatLog } from "../../src/server/chat-log";
import type { RunResult } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import {
  CHAT_ATTACH_ACCEPT,
  CHAT_ATTACH_AUDIO_MAX_BYTES,
  CHAT_ATTACH_DESIGN_MAX_BYTES,
  CHAT_ATTACH_IMAGE_MAX_BYTES,
  CHAT_ATTACH_OFFICE_MAX_BYTES,
  CHAT_ATTACH_PDF_MAX_BYTES,
  CHAT_ATTACH_SVG_MAX_BYTES,
  CHAT_ATTACH_TEXT_MAX_BYTES,
  CHAT_ATTACH_VIDEO_MAX_BYTES,
  isRasterImageAttachment,
  type ChatAttachment,
} from "../../src/shared/agent-chat";
import { installMiniDom } from "./helpers/mini-dom";

const HOST = "127.0.0.1:4177";
const ORIGIN = `http://${HOST}`;
const INBOX_TOKEN = "e".repeat(40);
const tmpRoots: string[] = [];

function makeTmp(prefix = "sd-ext-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpRoots.push(dir);
  return dir;
}

afterAll(() => {
  for (const d of tmpRoots) rmSync(d, { recursive: true, force: true });
});

/** Builds a valid zero-dep stored (method 0) ZIP archive with exact local headers, CD, and EOCD. */
function buildZip(
  entries: Array<{ name: string; data?: Uint8Array; fakeUncompressedSize?: number; fakeCompressedSize?: number }>,
): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBytes = enc.encode(e.name);
    const data = e.data ?? new Uint8Array(0);
    const compSize = e.fakeCompressedSize ?? data.byteLength;
    const uncompSize = e.fakeUncompressedSize ?? data.byteLength;

    const local = new Uint8Array(30 + nameBytes.byteLength + data.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); // PK\x03\x04
    lv.setUint16(4, 20, true);
    lv.setUint32(18, compSize, true);
    lv.setUint32(22, uncompSize, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.byteLength);
    localParts.push(local);

    const cd = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true); // PK\x01\x02
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(20, compSize, true);
    cv.setUint32(24, uncompSize, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.byteLength;
  }

  const cdOffset = offset;
  const cdSize = cdParts.reduce((s, p) => s + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // PK\x05\x06
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);

  const total = cdOffset + cdSize + eocd.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  for (const p of cdParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  out.set(eocd, pos);
  return out;
}

function makeDocx(): Uint8Array {
  return buildZip([
    { name: "[Content_Types].xml", data: new TextEncoder().encode("<Types/>") },
    { name: "word/document.xml", data: new TextEncoder().encode("<w:document/>") },
  ]);
}

function makeXlsx(): Uint8Array {
  return buildZip([
    { name: "[Content_Types].xml", data: new TextEncoder().encode("<Types/>") },
    { name: "xl/workbook.xml", data: new TextEncoder().encode("<workbook/>") },
  ]);
}

function makePptx(): Uint8Array {
  return buildZip([
    { name: "[Content_Types].xml", data: new TextEncoder().encode("<Types/>") },
    { name: "ppt/presentation.xml", data: new TextEncoder().encode("<presentation/>") },
  ]);
}

function makeMp4(extraBytes = 0): Uint8Array {
  const buf = new Uint8Array(20 + extraBytes);
  const v = new DataView(buf.buffer);
  v.setUint32(0, 20, false); // ftyp box size = 20
  buf.set(new TextEncoder().encode("ftypisom\x00\x00\x02\x00isom"), 4);
  return buf;
}

function makeMov(box: "ftyp" | "moov" | "mdat" | "wide" | "free" = "ftyp"): Uint8Array {
  const buf = new Uint8Array(16);
  const v = new DataView(buf.buffer);
  v.setUint32(0, box === "wide" ? 8 : 16, false);
  buf.set(new TextEncoder().encode(box), 4);
  if (box === "ftyp") buf.set(new TextEncoder().encode("qt  "), 8);
  return buf;
}

function makeWebm(): Uint8Array {
  return new Uint8Array([
    0x1a, 0x45, 0xdf, 0xa3, // EBML header
    0x9f, 0x42, 0x82, 0x84,
    0x77, 0x65, 0x62, 0x6d, // "webm"
    0x42, 0x87, 0x81, 0x02,
  ]);
}

function makeMp3Id3(): Uint8Array {
  return new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0x00]);
}

function makeMp3Sync(): Uint8Array {
  // MPEG-1 Layer III, 128 kbps, 44.1 kHz frame header
  return new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00]);
}

function makeWav(): Uint8Array {
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46, // RIFF
    0x24, 0x00, 0x00, 0x00,
    0x57, 0x41, 0x56, 0x45, // WAVE
    0x66, 0x6d, 0x74, 0x20,
  ]);
}

function makeAiPdf(): Uint8Array {
  return new TextEncoder().encode("%PDF-1.6\n%Illustrator\n%%EOF\n");
}

function makeAiPs(): Uint8Array {
  return new TextEncoder().encode("%!PS-Adobe-3.0\n%%Creator: Adobe Illustrator\n");
}

function makePsd(version: 1 | 2 = 1, extraBytes = 0): Uint8Array {
  const buf = new Uint8Array(26 + extraBytes);
  buf.set(new TextEncoder().encode("8BPS"), 0);
  buf[4] = 0;
  buf[5] = version;
  return buf;
}

function makeValidSvg(): Uint8Array {
  return new TextEncoder().encode(
    '<?xml version="1.0" encoding="UTF-8"?>\n<!-- logo -->\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24"/></svg>',
  );
}

describe("Expanded attachment matrix: validation, magic bytes, security headers, size tiers & safe rendering", () => {
  test("chat rejection owns the status across a poll, until valid staging, replacement or expiry", async () => {
    const dom = installMiniDom();
    try {
      const { ChatAttachmentsController } = await import("../../src/client/chat-attachments");
      const timers = new Map<number, () => void>();
      Object.defineProperty(globalThis, "window", { configurable: true, value: {
        addEventListener() {},
        setTimeout(fn: () => void, ms: number) { timers.set(ms, fn); return ms; },
        clearTimeout(ms: number) { timers.delete(ms); },
      } });
      Object.assign(document, { createDocumentFragment: () => document.createElement("div") });
      for (const id of ["agentAttach", "agentAttachInput", "agentStaging", "chatTextPreview",
        "chatTextBadge", "chatTextTitle", "chatTextBody", "chatTextDownload", "chatTextClose"]) {
        const el = document.createElement("div");
        el.id = id;
        document.body.append(el);
      }
      const status = document.createElement("span");
      const controller = new ChatAttachmentsController({
        status, dialog: document.createElement("dialog"), draft: document.createElement("textarea"),
        getKey: () => "live", isDemo: () => true, isOpenAndWritable: () => true, onChange() {},
      });
      const reject = () => controller.addFiles([new File(["bad"], "bad.html", { type: "text/html" })]);
      await reject();
      const warning = status.textContent;
      expect(warning).toBeTruthy();
      expect([...timers.keys()]).toEqual([5000]);
      controller.render();
      expect(controller.hasActiveError()).toBe(true);
      expect(status.textContent).toBe(warning);
      await controller.addFiles([new File(["a,b"], "ok.csv", { type: "text/csv" })]);
      expect(status.textContent).toBe("");
      expect(timers.size).toBe(0);
      await reject();
      status.textContent = "Channel offline";
      timers.get(5000)!();
      expect(status.textContent).toBe("Channel offline");
      await reject();
      timers.get(5000)!();
      expect(controller.hasActiveError()).toBe(false);
      expect(status.textContent).toBe("");
    } finally {
      dom.restore();
    }
  });

  test("accepts every new extension with valid magic bytes/structure and serves strict security headers", async () => {
    const dir = makeTmp("sd-ext-valid-");
    const store = new ChatAttachmentStore({ dir });

    const cases: Array<{
      name: string;
      bytes: Uint8Array;
      mime: string;
      expectedKind: ChatAttachment["kind"];
      expectedMime: string;
      expectNoStore: boolean;
    }> = [
      // NEW Text (2 MB)
      { name: "report.csv", bytes: new TextEncoder().encode("a,b\n1,2\n"), mime: "text/csv", expectedKind: "text", expectedMime: "text/plain; charset=utf-8", expectNoStore: false },
      { name: "table.tsv", bytes: new TextEncoder().encode("a\tb\n1\t2\n"), mime: "text/tab-separated-values", expectedKind: "text", expectedMime: "text/plain; charset=utf-8", expectNoStore: false },
      { name: "config.yaml", bytes: new TextEncoder().encode("key: value\n"), mime: "application/yaml", expectedKind: "text", expectedMime: "text/plain; charset=utf-8", expectNoStore: false },
      { name: "deploy.yml", bytes: new TextEncoder().encode("env: prod\n"), mime: "text/yaml", expectedKind: "text", expectedMime: "text/plain; charset=utf-8", expectNoStore: false },
      // NEW Office OpenXML (15 MB)
      { name: "spec.docx", bytes: makeDocx(), mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", expectedKind: "office", expectedMime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", expectNoStore: true },
      { name: "budget.xlsx", bytes: makeXlsx(), mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", expectedKind: "office", expectedMime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", expectNoStore: true },
      { name: "deck.pptx", bytes: makePptx(), mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", expectedKind: "office", expectedMime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", expectNoStore: true },
      // NEW SVG (2 MB, non-inline!)
      { name: "vector-mark.svg", bytes: makeValidSvg(), mime: "image/svg+xml", expectedKind: "svg", expectedMime: "image/svg+xml", expectNoStore: true },
      // NEW Video (50 MB)
      { name: "clip.mp4", bytes: makeMp4(), mime: "video/mp4", expectedKind: "video", expectedMime: "video/mp4", expectNoStore: true },
      { name: "capture.mov", bytes: makeMov("ftyp"), mime: "video/quicktime", expectedKind: "video", expectedMime: "video/quicktime", expectNoStore: true },
      { name: "capture-moov.mov", bytes: makeMov("moov"), mime: "video/quicktime", expectedKind: "video", expectedMime: "video/quicktime", expectNoStore: true },
      { name: "capture-mdat.mov", bytes: makeMov("mdat"), mime: "video/quicktime", expectedKind: "video", expectedMime: "video/quicktime", expectNoStore: true },
      { name: "capture-wide.mov", bytes: makeMov("wide"), mime: "video/quicktime", expectedKind: "video", expectedMime: "video/quicktime", expectNoStore: true },
      { name: "capture-free.mov", bytes: makeMov("free"), mime: "video/quicktime", expectedKind: "video", expectedMime: "video/quicktime", expectNoStore: true },
      { name: "demo.webm", bytes: makeWebm(), mime: "video/webm", expectedKind: "video", expectedMime: "video/webm", expectNoStore: true },
      // NEW Audio (15 MB)
      { name: "voice-id3.mp3", bytes: makeMp3Id3(), mime: "audio/mpeg", expectedKind: "audio", expectedMime: "audio/mpeg", expectNoStore: true },
      { name: "voice-sync.mp3", bytes: makeMp3Sync(), mime: "audio/mpeg", expectedKind: "audio", expectedMime: "audio/mpeg", expectNoStore: true },
      { name: "memo.m4a", bytes: makeMp4(), mime: "audio/mp4", expectedKind: "audio", expectedMime: "audio/mp4", expectNoStore: true },
      { name: "sample.wav", bytes: makeWav(), mime: "audio/wav", expectedKind: "audio", expectedMime: "audio/wav", expectNoStore: true },
      // NEW Design (50 MB)
      { name: "brand-pdf.ai", bytes: makeAiPdf(), mime: "application/postscript", expectedKind: "design", expectedMime: "application/postscript", expectNoStore: true },
      { name: "brand-ps.ai", bytes: makeAiPs(), mime: "application/postscript", expectedKind: "design", expectedMime: "application/postscript", expectNoStore: true },
      { name: "hero-v1.psd", bytes: makePsd(1), mime: "image/vnd.adobe.photoshop", expectedKind: "design", expectedMime: "image/vnd.adobe.photoshop", expectNoStore: true },
      { name: "hero-v2.psd", bytes: makePsd(2), mime: "image/vnd.adobe.photoshop", expectedKind: "design", expectedMime: "image/vnd.adobe.photoshop", expectNoStore: true },
    ];

    for (const c of cases) {
      const saved = store.save({ fileName: c.name, declaredMime: c.mime, bytes: c.bytes });
      expect(saved.kind).toBe(c.expectedKind);
      expect(saved.id).toMatch(/^[0-9a-f]{32}$/);

      const res = serveChatAttachment(saved.id, new Request(`${ORIGIN}/api/agent/attachment/${saved.id}`), store);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe(c.expectedMime);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="/);
      if (c.expectNoStore) {
        expect(res.headers.get("cache-control")).toBe("no-store");
      }
    }

    // Reloading index from disk preserves all new kinds & long OpenXML MIME types
    const reloaded = new ChatAttachmentStore({ dir });
    expect(reloaded.count).toBe(cases.length);
  });

  test("rejects forbidden extensions, spoofed magic bytes, generic .zip-as-.docx, wrong OpenXML parts, truncated/malformed ZIPs & zip bombs", () => {
    const html = new TextEncoder().encode("<!doctype html><html><body>hi</body></html>");
    const genericZip = buildZip([{ name: "hello.txt", data: new TextEncoder().encode("not office") }]);
    const contentTypesOnlyZip = buildZip([{ name: "[Content_Types].xml", data: new TextEncoder().encode("<Types/>") }]);
    const traversalZip = buildZip([
      { name: "[Content_Types].xml", data: new TextEncoder().encode("<Types/>") },
      { name: "word/../../evil.xml", data: new TextEncoder().encode("<x/>") },
    ]);
    const zipBomb = buildZip([
      { name: "[Content_Types].xml", data: new TextEncoder().encode("<Types/>") },
      { name: "word/document.xml", data: new Uint8Array(64), fakeCompressedSize: 64, fakeUncompressedSize: 200 * 1024 * 1024 },
    ]);
    const truncatedZip = makeDocx().slice(0, 48);

    const rejects: Array<[string, Uint8Array, string?]> = [
      // Forbidden extensions
      ["malware.exe", new Uint8Array([0x4d, 0x5a, 0x90, 0x00]), "application/x-msdownload"],
      ["page.html", html, "text/html"],
      ["page.htm", html, "text/html"],
      ["script.js", new TextEncoder().encode("alert(1)"), "text/javascript"],
      ["install.sh", new TextEncoder().encode("#!/bin/sh\nid"), "application/x-sh"],
      ["archive.zip", genericZip, "application/zip"],
      // NUL / invalid UTF-8 in new text formats
      ["bad.csv", new Uint8Array([0x61, 0x2c, 0x00, 0x62]), "text/csv"],
      ["bad.tsv", new Uint8Array([0xff, 0xfe, 0x80]), "text/tab-separated-values"],
      ["bad.yaml", new Uint8Array([0x6b, 0x00, 0x76]), "application/yaml"],
      ["bad.yml", new Uint8Array([0x80, 0x81, 0x82]), "application/yaml"],
      // Generic ZIP renamed to Office extensions
      ["renamed.docx", genericZip, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["renamed.xlsx", genericZip, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
      ["renamed.pptx", genericZip, "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
      ["missing-part.docx", contentTypesOnlyZip, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      // Cross-format Office spoofing (XLSX renamed to DOCX, DOCX renamed to PPTX)
      ["wrong-part.docx", makeXlsx(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["wrong-part.xlsx", makePptx(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
      ["wrong-part.pptx", makeDocx(), "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
      // Truncated / malformed / traversal / decompression bomb Office ZIP
      ["truncated.docx", truncatedZip, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["traversal.docx", traversalZip, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["bomb.docx", zipBomb, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["html.docx", html, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      // SVG XXE, DOCTYPE subset, HTML spoof, binary spoof, script prefix
      ["xxe.svg", new TextEncoder().encode('<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg>&xxe;</svg>'), "image/svg+xml"],
      ["entity-no-dt.svg", new TextEncoder().encode("<svg><!ENTITY x '1'/></svg>"), "image/svg+xml"],
      ["subset.svg", new TextEncoder().encode("<!DOCTYPE svg [ ]><svg/>"), "image/svg+xml"],
      ["html-doctype.svg", new TextEncoder().encode("<!DOCTYPE html><html><body><svg/></body></html>"), "image/svg+xml"],
      ["html-root.svg", new TextEncoder().encode("<html><svg/></html>"), "image/svg+xml"],
      ["script-root.svg", new TextEncoder().encode("<script>alert(1)</script><svg/>"), "image/svg+xml"],
      ["plain.svg", new TextEncoder().encode("hello <svg/>"), "image/svg+xml"],
      ["binary-nul.svg", new Uint8Array([0x3c, 0x73, 0x76, 0x67, 0x00, 0x3e]), "image/svg+xml"],
      ["bad-utf8.svg", new Uint8Array([0xff, 0xfe, 0x3c, 0x73, 0x76, 0x67, 0x3e]), "image/svg+xml"],
      // Spoofed Video / Audio / Design
      ["fake.mp4", html, "video/mp4"],
      ["text-ftyp.mp4", new TextEncoder().encode("AAAAftypisom1234"), "video/mp4"],
      ["fake.mov", html, "video/quicktime"],
      ["fake.webm", new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x6d, 0x61, 0x74, 0x72, 0x6f, 0x73, 0x6b, 0x61]), "video/webm"],
      ["fake.mp3", html, "audio/mpeg"],
      ["bad-sync.mp3", new Uint8Array([0xff, 0xff, 0xff, 0xff]), "audio/mpeg"],
      ["fake.m4a", html, "audio/mp4"],
      ["fake.wav", new TextEncoder().encode("RIFF\x10\x00\x00\x00AVI "), "audio/wav"],
      ["fake.ai", html, "application/postscript"],
      ["polyglot.ai", new TextEncoder().encode("<html>%PDF-1.4\n"), "application/postscript"],
      ["fake.psd", html, "image/vnd.adobe.photoshop"],
      ["bad-ver.psd", new Uint8Array([0x38, 0x42, 0x50, 0x53, 0x00, 0x03, 0x00, 0x00]), "image/vnd.adobe.photoshop"],
    ];

    for (const [fileName, bytes, declaredMime] of rejects) {
      let threw = false;
      try {
        validateAttachmentUpload({ fileName, declaredMime, bytes });
      } catch (e: any) {
        threw = true;
        expect(e.status).toBe(415);
      }
      expect(threw).toBe(true);
    }
  });

  test("enforces 2MB / 15MB / 50MB size tiers BEFORE writing to disk and accepts >15MB up to 50MB video/design payloads", async () => {
    const dir = makeTmp("sd-ext-size-");
    const store = new ChatAttachmentStore({ dir });

    expect(CHAT_ATTACH_TEXT_MAX_BYTES).toBe(2 * 1024 * 1024);
    expect(CHAT_ATTACH_SVG_MAX_BYTES).toBe(2 * 1024 * 1024);
    expect(CHAT_ATTACH_IMAGE_MAX_BYTES).toBe(15 * 1024 * 1024);
    expect(CHAT_ATTACH_PDF_MAX_BYTES).toBe(15 * 1024 * 1024);
    expect(CHAT_ATTACH_OFFICE_MAX_BYTES).toBe(15 * 1024 * 1024);
    expect(CHAT_ATTACH_AUDIO_MAX_BYTES).toBe(15 * 1024 * 1024);
    expect(CHAT_ATTACH_VIDEO_MAX_BYTES).toBe(50 * 1024 * 1024);
    expect(CHAT_ATTACH_DESIGN_MAX_BYTES).toBe(50 * 1024 * 1024);
    expect(CHAT_ATTACH_UPLOAD_MAX_BODY_BYTES).toBeGreaterThanOrEqual(50 * 1024 * 1024);
    expect(SERVER_MAX_REQUEST_BODY_BYTES).toBeGreaterThanOrEqual(CHAT_ATTACH_UPLOAD_MAX_BODY_BYTES);

    const postUpload = async (fileName: string, bytes: Uint8Array, mime: string) => {
      const form = new FormData();
      form.append("file", new File([new Uint8Array(bytes)], fileName, { type: mime }), fileName);
      const req = new Request(`${ORIGIN}/api/comment/attachment`, { method: "POST", body: form });
      try {
        const res = await handleAttachmentUpload(req, store, "/api/comment/attachment");
        return { status: res.status, data: await res.json() };
      } catch (e: any) {
        return { status: e.status ?? 500, code: e.code };
      }
    };

    // 1) Oversized 2MB categories (CSV + SVG) -> 413, zero files written to disk
    const bigCsv = new Uint8Array(CHAT_ATTACH_TEXT_MAX_BYTES + 1).fill(0x61);
    expect((await postUpload("big.csv", bigCsv, "text/csv")).status).toBe(413);

    const bigSvgPrefix = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><g><!--");
    const bigSvgSuffix = new TextEncoder().encode("--></g></svg>");
    const bigSvg = new Uint8Array(CHAT_ATTACH_SVG_MAX_BYTES + 16).fill(0x61);
    bigSvg.set(bigSvgPrefix, 0);
    bigSvg.set(bigSvgSuffix, bigSvg.byteLength - bigSvgSuffix.byteLength);
    expect((await postUpload("big.svg", bigSvg, "image/svg+xml")).status).toBe(413);

    // 2) Oversized 15MB categories (Audio WAV + Office DOCX) -> 413, zero files written
    const bigWav = new Uint8Array(CHAT_ATTACH_AUDIO_MAX_BYTES + 16);
    bigWav.set(makeWav(), 0);
    expect((await postUpload("big.wav", bigWav, "audio/wav")).status).toBe(413);

    const bigDocx = new Uint8Array(CHAT_ATTACH_OFFICE_MAX_BYTES + 16);
    bigDocx.set(makeDocx(), 0);
    expect((await postUpload("big.docx", bigDocx, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")).status).toBe(413);

    // Zero disk files written after all 413 rejections
    expect(readdirSync(dir)).toEqual([]);
    expect(store.count).toBe(0);

    // 3) 20 MB MP4 video (>15 MB, <=50 MB) and 20 MB PSD design -> ACCEPTED (201)
    const bigVideo = makeMp4(20 * 1024 * 1024);
    const upVid = await postUpload("walkthrough.mp4", bigVideo, "video/mp4");
    expect(upVid.status).toBe(201);
    expect((upVid.data as any).attachment.kind).toBe("video");
    expect((upVid.data as any).attachment.size).toBe(bigVideo.byteLength);

    const bigPsd = makePsd(1, 20 * 1024 * 1024);
    const upPsd = await postUpload("layered.psd", bigPsd, "image/vnd.adobe.photoshop");
    expect(upPsd.status).toBe(201);
    expect((upPsd.data as any).attachment.kind).toBe("design");

    // 4) > 50 MB video -> REJECTED (413) before disk write
    const tooBigVid = makeMp4(50 * 1024 * 1024);
    expect((await postUpload("huge.mp4", tooBigVid, "video/mp4")).status).toBe(413);
    expect(store.count).toBe(2);
  });

  test("sanitizes dangerous filenames and persists long OpenXML MIME metadata in ChatLog & sanitizeAttachmentList", () => {
    expect(sanitizeAttachmentName("../../\u202Eevil\r\nfile.docx", ".docx")).toBe("evilfile.docx");
    expect(sanitizeAttachmentName("../../\u202Eevil   file.docx", ".docx")).toBe("evil file.docx");
    expect(sanitizeAttachmentName("...hidden.svg", ".svg")).toBe("hidden.svg");
    expect(sanitizeAttachmentName("a".repeat(150) + ".pptx", ".pptx").length).toBeLessThanOrEqual(120);

    const docxAtt: ChatAttachment = {
      id: "1".repeat(32),
      name: "proposal.docx",
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      kind: "office",
      size: 4096,
      url: `/api/agent/attachment/${"1".repeat(32)}`,
    };
    const pptxAtt: ChatAttachment = {
      id: "2".repeat(32),
      name: "slides.pptx",
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      kind: "office",
      size: 8192,
      url: `/api/agent/attachment/${"2".repeat(32)}`,
    };
    const svgAtt: ChatAttachment = {
      id: "3".repeat(32),
      name: "logo.svg",
      mime: "image/svg+xml",
      kind: "svg",
      size: 512,
      url: `/api/agent/attachment/${"3".repeat(32)}`,
    };

    const sanitized = sanitizeAttachmentList([docxAtt, pptxAtt, svgAtt]);
    expect(sanitized).toHaveLength(3);
    expect(sanitized.map((a) => a.kind)).toEqual(["office", "office", "svg"]);

    const dir = makeTmp("sd-ext-chatlog-");
    const logPath = join(dir, "messages.json");
    const log = new ChatLog(logPath);
    log.save({
      agent: "Studio",
      channel: "a".repeat(32),
      title: "Home",
      id: "req-ext-001",
      source: "orca",
      role: "owner",
      text: "check files",
      status: "accepted",
      at: Date.now(),
      attachments: [docxAtt, pptxAtt, svgAtt],
    });
    const reloaded = new ChatLog(logPath);
    const msgs = reloaded.forChannel("a".repeat(32));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.attachments?.map((a) => a.kind)).toEqual(["office", "office", "svg"]);
  });

  test("Orca --file forwarding and Inbox Bearer /api/inbox/attachments/:id work cleanly for new extensions with no-store & attachment headers", async () => {
    const dir = makeTmp("sd-ext-flow-");
    const sentHandoffs: Array<{ files: string[]; body: string }> = [];
    const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    const item = {
      number: 99,
      status: "needs-you",
      title: "資料確認",
      description: "複数形式の資料を確認してください。",
      doneMeans: "確認完了",
      owner: { name: "ReviewBot" },
      question: {
        eventId: "evt-ext-99",
        text: "どれで進めますか？",
        decisions: [
          { question: "方針は？", replies: [{ label: "A", recommended: true }, { label: "B" }] },
          { question: "納期は？", replies: [{ label: "今週", recommended: true }, { label: "来週" }] },
        ],
      },
    };
    const app = createApp({
      demoMode: false,
      liveEnabled: true,
      demoShareEnabled: false,
      providers: "all",
      publicUrl: null,
      allowedHosts: buildAllowedHosts(""),
      lexiconPath: null,
      historyStorePath: join(dir, "history.json"),
      inboxStorePath: join(dir, "inbox.json"),
      chatAttachmentsDir: join(dir, "chat-attachments"),
      inboxToken: INBOX_TOKEN,
      botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
      mediaPolicy: buildMediaPolicy({ roots: [dir] }),
      runner: async (args) => {
        const cmd = args.slice(0, 2).join(" ");
        if (cmd === "bot list") return ok({ bots: [{ id: "b99", name: "ReviewBot", paused: false, chats: { count: 1 } }] });
        if (cmd === "bot item" && args[2] === "list") return ok({ items: [item], counts: { needs_you: 1 } });
        if (cmd === "bot item" && args[2] === "show") return ok({ item, events: [] });
        if (cmd === "worktree ps" || cmd === "bot work") return ok({ worktrees: [], items: [] });
        if (cmd === "orchestration send") {
          const bodyIdx = args.indexOf("--body-file");
          const body = bodyIdx >= 0 && args[bodyIdx + 1] ? readFileSync(args[bodyIdx + 1]!, "utf8") : "";
          const files: string[] = [];
          for (let i = 0; i < args.length; i++) if (args[i] === "--file" && args[i + 1]) files.push(args[i + 1]!);
          sentHandoffs.push({ files, body });
          return ok({ delivered: true });
        }
        throw new Error(`unexpected CLI: ${args.join(" ")}`);
      },
    });

    try {
      const upload = async (name: string, bytes: Uint8Array, mime: string) => {
        const form = new FormData();
        form.append("file", new File([new Uint8Array(bytes)], name, { type: mime }), name);
        const res = await app.fetch(
          new Request(`${ORIGIN}/api/comment/attachment`, {
            method: "POST",
            headers: { host: HOST, origin: ORIGIN, "x-swipedeck-token": app.token },
            body: form,
          }),
        );
        return { status: res.status, data: (await res.json()) as any };
      };

      const upSvg = await upload("logo.svg", makeValidSvg(), "image/svg+xml");
      const upDocx = await upload("spec.docx", makeDocx(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      expect(upSvg.status).toBe(201);
      expect(upDocx.status).toBe(201);
      const svgAtt = upSvg.data.attachment as ChatAttachment;
      const docxAtt = upDocx.data.attachment as ChatAttachment;

      // 1) Orca sequence per-question comment: forwards --file args AND keeps --body-file path-free
      await app.fetch(new Request(`${ORIGIN}/api/queue?mode=live`, { headers: { host: HOST } }));
      const decRes = await app.fetch(
        new Request(`${ORIGIN}/api/decide`, {
          method: "POST",
          headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": app.token },
          body: JSON.stringify({
            cardId: "orca:ReviewBot:99",
            botName: "ReviewBot",
            itemNumber: 99,
            mode: "live",
            confirmLive: true,
            requestId: `req-${randomUUID().slice(0, 12)}`,
            answers: [
              { q: 0, comment: "SVGとDOCXを添付します", attachmentIds: [svgAtt.id, docxAtt.id] },
              { q: 1, dir: "right" },
            ],
          }),
        }),
      );
      expect(decRes.status).toBe(200);
      expect(sentHandoffs).toHaveLength(1);
      const attDir = realpathSync(join(dir, "chat-attachments"));
      expect(sentHandoffs[0]!.files).toEqual([join(attDir, `${svgAtt.id}.svg`), join(attDir, `${docxAtt.id}.docx`)]);
      expect(sentHandoffs[0]!.body).not.toContain(dir);
      expect(sentHandoffs[0]!.body).not.toContain("chat-attachments");

      // 2) Inbox Bearer download enforces Bearer + attachment + CSP sandbox + nosniff + no-store
      const noAuth = await app.fetch(new Request(`${ORIGIN}/api/inbox/attachments/${svgAtt.id}`, { headers: { host: HOST } }));
      expect(noAuth.status).toBe(401);
      const authSvg = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/attachments/${svgAtt.id}`, {
          headers: { host: HOST, authorization: `Bearer ${INBOX_TOKEN}` },
        }),
      );
      expect(authSvg.status).toBe(200);
      expect(authSvg.headers.get("content-type")).toBe("image/svg+xml");
      expect(authSvg.headers.get("content-disposition")).toMatch(/^attachment; filename="logo\.svg"/);
      expect(authSvg.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(authSvg.headers.get("x-content-type-options")).toBe("nosniff");
      expect(authSvg.headers.get("cache-control")).toBe("no-store");
    } finally {
      app.inbox?.dispose();
    }
  });

  test("the Android app's file picker knows every type the page asks for (#567)", () => {
    // The app ignores a type it does not know, so a format added only here could not be picked on the phone.
    const kotlin = readFileSync(
      join(import.meta.dir, "../../android/app/src/main/java/com/ximanuki/swipedeck/WebFileChooser.kt"),
      "utf8",
    );
    const literals = (code: string) => [...code.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    const isExt = (token: string) => token.startsWith(".");
    const between = (from: string, to: string) => {
      const start = kotlin.indexOf(from);
      expect(start).toBeGreaterThan(-1);
      return kotlin.slice(start, kotlin.indexOf(to, start));
    };

    // Each format says three things: what the page may call it, and what a picked file may be (type, ending).
    interface Format { tokens: string[]; mimes: string[]; extensions: string[] }
    const listed: Format[] = between("private val ATTACHMENT_FORMATS", "\n    )\n")
      .split("AttachmentFormat(")
      .slice(1)
      .map((code) => {
        const [tokens, mimes, extensions, ...rest] = [...code.matchAll(/(?:setOf|listOf)\(([^)]*)\)/g)].map((m) => literals(m[1]!));
        expect(rest).toEqual([]);
        return { tokens: tokens!, mimes: mimes!, extensions: extensions! };
      });
    const inline: Format[] = [...between("when (token) {", "else -> {").matchAll(/^ {16}("[^\n]*") -> \{\n([\s\S]*?)^ {16}\}/gm)]
      .filter((m) => m[1] !== '"image/*"')
      .map((m) => ({
        tokens: literals(m[1]!),
        mimes: [...m[2]!.matchAll(/allowedMimes\.add\("([^"]+)"\)/g)].map((x) => x[1]!),
        extensions: [...m[2]!.matchAll(/allowedExts\.add\("([^"]+)"\)/g)].map((x) => x[1]!),
      }));
    expect([listed.length, inline.length]).toEqual([14, 8]);

    // What the page may ask for is what a picked file may be, format by format.
    for (const { tokens, mimes, extensions } of [...listed, ...inline]) {
      expect(extensions.toSorted()).toEqual(tokens.filter(isExt).toSorted());
      const alias = "image/jpg"; // not a real type: files never carry it
      expect(tokens.filter((token) => !isExt(token) && token !== alias && !mimes.includes(token))).toEqual([]);
    }

    const app = [...listed, ...inline].flatMap(({ tokens }) => tokens);
    const svg = new Set(["image/svg+xml", ".svg"]); // left out of the app's picker on purpose
    const page = CHAT_ATTACH_ACCEPT.split(",").filter((token) => !svg.has(token));
    const onlyInApp = [".avif"]; // the background picture's picker asks for it
    expect(page.filter(isExt).concat(onlyInApp).toSorted()).toEqual(app.filter(isExt).toSorted());
    expect(page.filter((token) => !isExt(token) && !app.includes(token))).toEqual([]);
  });

  test("client rendering NEVER renders uploaded .svg in <img>/<iframe>/<object>/<embed> and uses unified CHAT_ATTACH_ACCEPT", async () => {
    const dom = installMiniDom({ language: "ja-JP" });
    try {
      const {
        attachmentsToMediaAssets,
        extBadgeLabel,
        renderBubbleAttachments,
        renderStagedStrip,
        resolveClientFile,
      } = await import("../../src/client/chat-attachments");

      // Defense-in-depth: even tampered kind:"image" on an .svg is NEVER treated as raster
      expect(isRasterImageAttachment({ kind: "svg", mime: "image/svg+xml", name: "a.svg" })).toBe(false);
      expect(isRasterImageAttachment({ kind: "image", mime: "image/svg+xml", name: "a.svg" })).toBe(false);
      expect(isRasterImageAttachment({ kind: "image", mime: "image/png", name: "a.svg" })).toBe(false);
      expect(isRasterImageAttachment({ kind: "image", mime: "image/png", name: "a.png" })).toBe(true);

      expect(extBadgeLabel("report.csv", "text")).toBe("CSV");
      expect(extBadgeLabel("spec.docx", "office")).toBe("DOCX");
      expect(extBadgeLabel("logo.svg", "svg")).toBe("SVG");
      expect(extBadgeLabel("clip.webm", "video")).toBe("WEBM");
      expect(extBadgeLabel("voice.m4a", "audio")).toBe("M4A");
      expect(extBadgeLabel("art.psd", "design")).toBe("PSD");

      // resolveClientFile accepts new extensions and rejects forbidden ones
      expect(resolveClientFile(new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" }))?.kind).toBe("svg");
      expect(resolveClientFile(new File(["a,b"], "data.csv", { type: "text/csv" }))?.kind).toBe("text");
      expect(resolveClientFile(new File(["x"], "spec.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }))?.kind).toBe("office");
      expect(resolveClientFile(new File(["x"], "clip.mp4", { type: "video/mp4" }))?.kind).toBe("video");
      expect(resolveClientFile(new File(["x"], "voice.mp3", { type: "audio/mpeg" }))?.kind).toBe("audio");
      expect(resolveClientFile(new File(["x"], "art.ai", { type: "application/postscript" }))?.kind).toBe("design");
      expect(resolveClientFile(new File(["<html></html>"], "page.html", { type: "text/html" }))).toBeNull();
      expect(resolveClientFile(new File(["zip"], "pack.zip", { type: "application/zip" }))).toBeNull();
      expect(resolveClientFile(new File(["mz"], "app.exe", { type: "application/x-msdownload" }))).toBeNull();

      const atts: ChatAttachment[] = [
        { id: "1".repeat(32), name: "vector.svg", mime: "image/svg+xml", kind: "svg", size: 256, url: `/api/comment/attachment/${"1".repeat(32)}` },
        { id: "2".repeat(32), name: "spec.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "office", size: 4096, url: `/api/comment/attachment/${"2".repeat(32)}` },
        { id: "3".repeat(32), name: "data.csv", mime: "text/csv", kind: "text", size: 128, url: `/api/comment/attachment/${"3".repeat(32)}` },
        { id: "4".repeat(32), name: "demo.mp4", mime: "video/mp4", kind: "video", size: 1024 * 1024, url: `/api/comment/attachment/${"4".repeat(32)}` },
        { id: "5".repeat(32), name: "voice.wav", mime: "audio/wav", kind: "audio", size: 8192, url: `/api/comment/attachment/${"5".repeat(32)}` },
        { id: "6".repeat(32), name: "art.psd", mime: "image/vnd.adobe.photoshop", kind: "design", size: 2048, url: `/api/comment/attachment/${"6".repeat(32)}` },
      ];

      // None of these enter fullscreen media assets
      expect(attachmentsToMediaAssets(atts)).toHaveLength(0);

      const openedText: ChatAttachment[] = [];
      const bubble = renderBubbleAttachments(atts, {
        onOpenMedia: () => {},
        onOpenText: (att) => openedText.push(att),
      });

      // ZERO <img>, <iframe>, <object>, <embed> elements anywhere!
      expect(bubble.querySelectorAll("img")).toHaveLength(0);
      expect(bubble.querySelectorAll("iframe")).toHaveLength(0);
      expect(bubble.querySelectorAll("object")).toHaveLength(0);
      expect(bubble.querySelectorAll("embed")).toHaveLength(0);

      // 5 non-inline download chips (svg, docx, mp4, wav, psd) + 1 text preview chip (csv)
      const dlChips = bubble.querySelectorAll('[data-testid="chat-att-file"]');
      expect(dlChips).toHaveLength(5);
      const svgChip = bubble.querySelector<HTMLAnchorElement>('[data-att-kind="svg"]');
      expect(svgChip).not.toBeNull();
      expect(svgChip!.tagName).toBe("A");
      expect(svgChip!.getAttribute("download")).toBe("vector.svg");
      expect(svgChip!.getAttribute("href")).toBe(`/api/comment/attachment/${"1".repeat(32)}`);

      const csvBtn = bubble.querySelector<HTMLButtonElement>('[data-testid="chat-att-text"]');
      expect(csvBtn).not.toBeNull();
      csvBtn!.click();
      expect(openedText).toHaveLength(1);
      expect(openedText[0]!.name).toBe("data.csv");

      // Staging strip also NEVER creates <img> for svg
      (dom.document as any).createDocumentFragment = () => dom.document.createElement("div");
      const staging = dom.document.createElement("div") as unknown as HTMLElement;
      renderStagedStrip(
        staging,
        [
          { localId: "s1", name: "vector.svg", size: 256, kind: "svg", status: "ready", previewUrl: "blob:never-used" },
          { localId: "s2", name: "spec.docx", size: 4096, kind: "office", status: "ready" },
        ],
        () => {},
      );
      expect(staging.querySelectorAll("img")).toHaveLength(0);
      expect(staging.querySelectorAll('[data-testid="staged-item-svg"]')).toHaveLength(1);
      expect(staging.querySelectorAll('[data-testid="staged-item-office"]')).toHaveLength(1);

      expect(CHAT_ATTACH_ACCEPT).toContain(".svg");
      expect(CHAT_ATTACH_ACCEPT).toContain(".docx");
      expect(CHAT_ATTACH_ACCEPT).toContain(".mp4");
      expect(CHAT_ATTACH_ACCEPT).toContain(".psd");
      expect(CHAT_ATTACH_ACCEPT).not.toContain(".html");
      expect(CHAT_ATTACH_ACCEPT).not.toContain(".zip");

      // Finding 7: distinct cues (.is-download vs .is-preview) and non-redundant size text
      expect(svgChip!.querySelector(".chat-att-cue.is-download")).not.toBeNull();
      expect(svgChip!.querySelector(".chat-att-size")?.textContent).toBe("256 B");
      expect(csvBtn!.querySelector(".chat-att-cue.is-preview")).not.toBeNull();
      expect(csvBtn!.querySelector(".chat-att-size")?.textContent).toBe("128 B");

      // Finding 8: Adobe vendor MIME types accepted on client
      expect(resolveClientFile(new File(["%PDF-1.6"], "logo.ai", { type: "application/vnd.adobe.illustrator" }))?.kind).toBe("design");
      expect(resolveClientFile(new File(["8BPS\x00\x01"], "hero.psd", { type: "application/vnd.adobe.photoshop" }))?.kind).toBe("design");
    } finally {
      dom.restore();
    }
  });

  test("R1 P0 Auth: GET/HEAD /api/comment/attachment/:id & /api/agent/attachment/:id enforce session cookie, X-SwipeDeck-Token, or valid Bearer; /api/inbox/attachments/:id is Bearer-only", async () => {
    const dir = makeTmp("sd-ext-auth-");
    const app = createApp({
      demoMode: false,
      liveEnabled: true,
      demoShareEnabled: false,
      providers: "all",
      publicUrl: null,
      allowedHosts: buildAllowedHosts(""),
      lexiconPath: null,
      historyStorePath: join(dir, "history.json"),
      inboxStorePath: join(dir, "inbox.json"),
      chatAttachmentsDir: join(dir, "chat-attachments"),
      inboxToken: INBOX_TOKEN,
      botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
      mediaPolicy: buildMediaPolicy({ roots: [dir] }),
    });

    try {
      // GET / issues HttpOnly; SameSite=Strict; Path=/api/ session cookie
      const idxRes = await app.fetch(new Request(`${ORIGIN}/`, { headers: { host: HOST } }));
      expect(idxRes.status).toBe(200);
      const setCookie = idxRes.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain("swipedeck_session=");
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Strict");
      expect(setCookie).toContain("Path=/api/");
      const cookiePair = setCookie.split(";")[0]!;

      const uploadTo = async (endpoint: string, name: string, bytes: Uint8Array, mime: string) => {
        const form = new FormData();
        form.append("file", new File([new Uint8Array(bytes)], name, { type: mime }), name);
        const res = await app.fetch(
          new Request(`${ORIGIN}${endpoint}`, {
            method: "POST",
            headers: { host: HOST, origin: ORIGIN, "x-swipedeck-token": app.token },
            body: form,
          }),
        );
        expect(res.status).toBe(201);
        return ((await res.json()) as { attachment: ChatAttachment }).attachment;
      };

      const cmAtt = await uploadTo("/api/comment/attachment", "mark.svg", makeValidSvg(), "image/svg+xml");
      const agAtt = await uploadTo("/api/agent/attachment", "spec.docx", makeDocx(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");

      for (const route of [`/api/comment/attachment/${cmAtt.id}`, `/api/agent/attachment/${agAtt.id}`]) {
        for (const method of ["GET", "HEAD"] as const) {
          // 1) No auth -> 401 + Cache-Control: no-store
          const noAuth = await app.fetch(new Request(`${ORIGIN}${route}`, { method, headers: { host: HOST } }));
          expect(noAuth.status).toBe(401);
          expect(noAuth.headers.get("cache-control")).toBe("no-store");

          // 2) Wrong Bearer -> 401 + Cache-Control: no-store
          const badBearer = await app.fetch(
            new Request(`${ORIGIN}${route}`, { method, headers: { host: HOST, authorization: "Bearer wrong-token" } }),
          );
          expect(badBearer.status).toBe(401);
          expect(badBearer.headers.get("cache-control")).toBe("no-store");

          // 3) Wrong Bearer WITH valid session cookie -> STILL 401 + Cache-Control: no-store!
          const badBearerWithCookie = await app.fetch(
            new Request(`${ORIGIN}${route}`, {
              method,
              headers: { host: HOST, cookie: cookiePair, authorization: "Bearer wrong-token" },
            }),
          );
          expect(badBearerWithCookie.status).toBe(401);
          expect(badBearerWithCookie.headers.get("cache-control")).toBe("no-store");

          // 4) Valid session cookie -> 200
          const withCookie = await app.fetch(
            new Request(`${ORIGIN}${route}`, { method, headers: { host: HOST, cookie: cookiePair } }),
          );
          expect(withCookie.status).toBe(200);

          // 5) Valid X-SwipeDeck-Token -> 200
          const withCsrf = await app.fetch(
            new Request(`${ORIGIN}${route}`, { method, headers: { host: HOST, "x-swipedeck-token": app.token } }),
          );
          expect(withCsrf.status).toBe(200);

          // 6) Valid Bearer -> 200
          const withBearer = await app.fetch(
            new Request(`${ORIGIN}${route}`, { method, headers: { host: HOST, authorization: `Bearer ${INBOX_TOKEN}` } }),
          );
          expect(withBearer.status).toBe(200);
        }
      }

      // /api/inbox/attachments/:id remains strictly Bearer-only (cookie-only -> 401)
      const inboxCookieOnly = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/attachments/${cmAtt.id}`, { headers: { host: HOST, cookie: cookiePair } }),
      );
      expect(inboxCookieOnly.status).toBe(401);
      expect(inboxCookieOnly.headers.get("cache-control")).toBe("no-store");

      const inboxBearerOk = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/attachments/${cmAtt.id}`, {
          headers: { host: HOST, authorization: `Bearer ${INBOX_TOKEN}` },
        }),
      );
      expect(inboxBearerOk.status).toBe(200);
    } finally {
      app.inbox?.dispose();
    }
  });

  test("R1 P1-1: POST /api/comment forwards --file args and omits raw local paths from Orca --body-file", async () => {
    const dir = makeTmp("sd-ext-comment-nopath-");
    const sent: Array<{ files: string[]; body: string }> = [];
    const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    const item = {
      number: 77,
      status: "needs-you",
      title: "単体コメント確認",
      description: "コメント添付時の本文パス非混入を確認します。",
      doneMeans: "完了",
      owner: { name: "ReviewBot" },
      question: {
        eventId: "evt-cm-77",
        text: "確認してください",
        decisions: [{ question: "よいですか？", replies: [{ label: "OK", recommended: true }] }],
      },
    };
    const app = createApp({
      demoMode: false,
      liveEnabled: true,
      demoShareEnabled: false,
      providers: "orca",
      publicUrl: null,
      allowedHosts: buildAllowedHosts(""),
      lexiconPath: null,
      historyStorePath: join(dir, "history.json"),
      chatAttachmentsDir: join(dir, "chat-attachments"),
      inboxStorePath: null,
      inboxToken: INBOX_TOKEN,
      botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
      mediaPolicy: buildMediaPolicy({ roots: [dir] }),
      runner: async (args) => {
        const cmd = args.slice(0, 2).join(" ");
        if (cmd === "bot list") return ok({ bots: [{ id: "b77", name: "ReviewBot", paused: false, chats: { count: 1 } }] });
        if (cmd === "bot item" && args[2] === "list") return ok({ items: [item], counts: { needs_you: 1 } });
        if (cmd === "bot item" && args[2] === "show") return ok({ item, events: [] });
        if (cmd === "worktree ps" || cmd === "bot work") return ok({ worktrees: [], items: [] });
        if (cmd === "orchestration send") {
          const bodyIdx = args.indexOf("--body-file");
          const body = bodyIdx >= 0 && args[bodyIdx + 1] ? readFileSync(args[bodyIdx + 1]!, "utf8") : "";
          const files: string[] = [];
          for (let i = 0; i < args.length; i++) if (args[i] === "--file" && args[i + 1]) files.push(args[i + 1]!);
          sent.push({ files, body });
          return ok({ delivered: true });
        }
        throw new Error(`unexpected CLI: ${args.join(" ")}`);
      },
    });
    try {
      await app.fetch(new Request(`${ORIGIN}/api/queue?mode=live`, { headers: { host: HOST } }));
      const form = new FormData();
      form.append("file", new File([new Uint8Array(makeDocx())], "spec.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }), "spec.docx");
      const up = await app.fetch(
        new Request(`${ORIGIN}/api/comment/attachment`, {
          method: "POST",
          headers: { host: HOST, origin: ORIGIN, "x-swipedeck-token": app.token },
          body: form,
        }),
      );
      const att = ((await up.json()) as { attachment: ChatAttachment }).attachment;

      const res = await app.fetch(
        new Request(`${ORIGIN}/api/comment`, {
          method: "POST",
          headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": app.token },
          body: JSON.stringify({
            cardId: "orca:ReviewBot:77",
            botName: "ReviewBot",
            itemNumber: 77,
            text: "DOCXを確認してください",
            chips: [],
            attachmentIds: [att.id],
            mode: "live",
            confirmLive: true,
            requestId: `req-${randomUUID().slice(0, 12)}`,
          }),
        }),
      );
      expect(res.status).toBe(200);
      expect(sent).toHaveLength(1);
      const attDir = realpathSync(join(dir, "chat-attachments"));
      expect(sent[0]!.files).toEqual([join(attDir, `${att.id}.docx`)]);
      expect(sent[0]!.body).toContain("[添付ファイル]");
      expect(sent[0]!.body).toContain("- spec.docx");
      expect(sent[0]!.body).not.toContain(dir);
      expect(sent[0]!.body).not.toContain("chat-attachments");
    } finally {
      app.inbox?.dispose();
    }
  });

  test("R1 P1-2: bounded streaming body reader rejects chunked >64 KiB JSON, /mcp, and non-JSON /api/demo-share/start with 413", async () => {
    const dir = makeTmp("sd-ext-bounded-");
    const app = createApp({
      demoMode: false,
      liveEnabled: true,
      demoShareEnabled: true,
      providers: "all",
      publicUrl: null,
      allowedHosts: buildAllowedHosts(""),
      lexiconPath: null,
      historyStorePath: join(dir, "history.json"),
      inboxStorePath: join(dir, "inbox.json"),
      chatAttachmentsDir: join(dir, "chat-attachments"),
      inboxToken: INBOX_TOKEN,
      botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
      mediaPolicy: buildMediaPolicy({ roots: [dir] }),
    });

    const chunkedStream = (chunkSize: number, count: number) => {
      let sentChunks = 0;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sentChunks >= count) {
            controller.close();
            return;
          }
          sentChunks++;
          controller.enqueue(new Uint8Array(chunkSize).fill(0x61));
        },
      });
    };

    try {
      // 1) Chunked >64 KiB JSON to /api/comment (no Content-Length) -> 413
      const bigJsonRes = await app.fetch(
        new Request(`${ORIGIN}/api/comment`, {
          method: "POST",
          headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": app.token },
          body: chunkedStream(16 * 1024, 6), // 96 KiB
        }),
      );
      expect(bigJsonRes.status).toBe(413);

      // 2) Chunked >64 KiB JSON to /mcp -> 413
      const bigMcpRes = await app.fetch(
        new Request(`${ORIGIN}/mcp`, {
          method: "POST",
          headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", authorization: `Bearer ${INBOX_TOKEN}` },
          body: chunkedStream(16 * 1024, 6),
        }),
      );
      expect(bigMcpRes.status).toBe(413);

      // 3) Non-JSON POST /api/demo-share/start with non-empty chunked body -> 413 immediately
      const nonJsonDemoRes = await app.fetch(
        new Request(`${ORIGIN}/api/demo-share/start`, {
          method: "POST",
          headers: { host: HOST, origin: ORIGIN, "content-type": "text/plain", "x-swipedeck-token": app.token },
          body: chunkedStream(1024, 2),
        }),
      );
      expect(nonJsonDemoRes.status).toBe(413);

      // 4) Chunked >2 MiB + 64 KiB multipart to /api/rail-avatar -> 413
      const bigAvatarRes = await app.fetch(
        new Request(`${ORIGIN}/api/rail-avatar`, {
          method: "POST",
          headers: {
            host: HOST,
            origin: ORIGIN,
            "content-type": "multipart/form-data; boundary=----sdtest",
            "x-swipedeck-token": app.token,
          },
          body: chunkedStream(256 * 1024, 12), // 3 MiB
        }),
      );
      expect(bigAvatarRes.status).toBe(413);
    } finally {
      app.inbox?.dispose();
    }
  });

  test("R1 P2-1 & P3: UTF-16 surrogate emoji filenames never throw URIError 500, OpenXML rejects local-name mismatch & drive letters, Adobe vendor MIMEs work", () => {
    const dir = makeTmp("sd-ext-surrogate-");
    const store = new ChatAttachmentStore({ dir });

    // 1) Long emoji filenames that slice mid-surrogate pair -> well-formed UTF-16 & 200 download!
    const docxName = "🎨".repeat(60) + ".docx";
    const svgName = "a" + "🎨".repeat(60) + ".svg";
    const savedDocx = store.save({
      fileName: docxName,
      declaredMime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      bytes: makeDocx(),
    });
    const savedSvg = store.save({
      fileName: svgName,
      declaredMime: "image/svg+xml",
      bytes: makeValidSvg(),
    });
    expect(() => encodeURIComponent(savedDocx.name)).not.toThrow();
    expect(() => encodeURIComponent(savedSvg.name)).not.toThrow();

    const resDocx = serveChatAttachment(savedDocx.id, new Request(`${ORIGIN}/api/agent/attachment/${savedDocx.id}`), store);
    expect(resDocx.status).toBe(200);
    expect(resDocx.headers.get("content-disposition")).toContain("filename*=UTF-8''");

    const resSvg = serveChatAttachment(savedSvg.id, new Request(`${ORIGIN}/api/agent/attachment/${savedSvg.id}`), store);
    expect(resSvg.status).toBe(200);
    expect(resSvg.headers.get("content-disposition")).toContain("filename*=UTF-8''");

    // Inject lone high surrogate directly into index.json and confirm loadIndex() re-sanitizes cleanly
    const idxPath = join(dir, "index.json");
    const rawIdx = JSON.parse(readFileSync(idxPath, "utf8"));
    rawIdx.items[0].name = "bad\uD83C.docx";
    writeFileSync(idxPath, JSON.stringify(rawIdx));
    const reloaded = new ChatAttachmentStore({ dir });
    const reloadedRes = serveChatAttachment(savedDocx.id, new Request(`${ORIGIN}/api/agent/attachment/${savedDocx.id}`), reloaded);
    expect(reloadedRes.status).toBe(200);

    // 2) OpenXML local-header vs Central Directory filename mismatch -> 415
    const mismatched = makeDocx();
    // Flip a byte inside the local header filename "[Content_Types].xml" (offset 30) while leaving CD untouched
    mismatched[31] = 0x58; // 'X'
    expect(() =>
      validateAttachmentUpload({
        fileName: "mismatch.docx",
        declaredMime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        bytes: mismatched,
      }),
    ).toThrow();

    // 3) OpenXML Windows drive-letter entry prefix -> 415
    const driveZip = buildZip([
      { name: "[Content_Types].xml", data: new TextEncoder().encode("<Types/>") },
      { name: "C:/word/document.xml", data: new TextEncoder().encode("<w:document/>") },
    ]);
    expect(() =>
      validateAttachmentUpload({
        fileName: "drive.docx",
        declaredMime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        bytes: driveZip,
      }),
    ).toThrow();

    // 4) Adobe vendor MIME types accepted on server
    expect(
      validateAttachmentUpload({
        fileName: "logo.ai",
        declaredMime: "application/vnd.adobe.illustrator",
        bytes: makeAiPdf(),
      }).spec.kind,
    ).toBe("design");
    expect(
      validateAttachmentUpload({
        fileName: "hero.psd",
        declaredMime: "application/vnd.adobe.photoshop",
        bytes: makePsd(1),
      }).spec.kind,
    ).toBe("design");
  });
});
