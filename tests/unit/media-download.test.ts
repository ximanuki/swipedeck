// Item #542 Unit Tests:
// - Shared filename sanitization, MIME extension completion, RFC 5987 Content-Disposition, URL allowlist & ?download=1 builder
// - Server ?download=1 handling across /api/media/:id, /api/history-media/:id, /api/agent/attachment/:id,
//   /api/comment/attachment/:id, /api/inbox/attachments/:id, /api/sandbox-media/:id, /sandbox/demo-preview.mp4
//   (RFC 5987 Japanese filenames, query override rejection, path non-exposure, security headers, 401 auth, HEAD & Range)
// - FullscreenController #fsDownload sync (slides, compare mode, unsafe URLs, i18n JA/EN, toast & propagation stop, close cleanup)
// - Built public/sw.js pass-through for ?download=1 requests

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  contentDispositionAttachment,
  DOWNLOAD_LENGTH_HEADER,
  isDownloadRequested,
  mimeToExtension,
  parseContentDispositionFilename,
  resolveDownloadTarget,
  safeDownloadFilename,
} from "../../src/shared/media-download";
import type { Card, MediaAsset } from "../../src/shared/types";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy, MEDIA_TYPES, MediaRegistry, SESSION_COOKIE_NAME } from "../../src/server/security";
import { HistoryMediaStore, serveHistoryMedia } from "../../src/server/history-media";
import { ChatAttachmentStore, serveChatAttachment } from "../../src/server/chat-attachments";
import { PdfRenderer } from "../../src/server/pdf-render";
import { installMiniDom, MiniElement, MiniEvent, type InstalledDom } from "./helpers/mini-dom";

const ROOT = resolve(import.meta.dir, "../..");

function sha256(buf: Uint8Array | Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

// Minimal valid 1x1 PNG binary
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

/** Every shape of a file name (#542): what is on screen, the file's type, and the name the file gets everywhere. */
const LONG = "あ".repeat(200);
const same = (names: string[], mime: string | null) => names.map((name): [string, string | null, string] => [name, mime, name]);
const NAMES: Array<[screen: string, mime: string | null, given: string]> = [
  // Ends in an extension there is, whatever the type says.
  ...same(["photo.jpg", "PHOTO.JPG", "図.jpeg", "図.Tif", "写真.HEIC", "名刺.eps", "動き.3gp", "控え.7z", "data.yml", "README.markdown", "運転.log", "🎉.png", "v1.2.webp"], "image/png"),
  // The end after the last dot is a number, or no extension there is.
  ["現場 2026.12.24", "image/png", "現場 2026.12.24.png"],
  ["契約書 No.5", "application/pdf", "契約書 No.5.pdf"],
  ["配置図 v1.2", "image/svg+xml", "配置図 v1.2.svg"],
  ["見積 Ver.B", "application/pdf", "見積 Ver.B.pdf"],
  ["議事録.final2", "text/plain", "議事録.final2.txt"],
  ["🎉 完成 v2.0", "video/mp4", "🎉 完成 v2.0.mp4"],
  // No dot, or one in the middle.
  ["報告書の画像", "image/png", "報告書の画像.png"],
  ["録音 Ver.2 最終", "audio/wav", "録音 Ver.2 最終.wav"],
  ["demo.png（今の画面）", "image/png", "demo.png（今の画面）.png"],
  // Dots at the end, or nothing else.
  ["報告書.", "image/png", "報告書.png"],
  ["現場 2026.12.24.", "image/png", "現場 2026.12.24.png"],
  ["...", "application/pdf", "attachment.pdf"],
  // A type that names no extension.
  ...same(["data.xyz", "archive.tar.gz", "現場 2026.12.24", "報告書"], "application/octet-stream"),
  // Too long: the end is cut, the extension stays.
  [LONG, "image/png", `${LONG.slice(0, 116)}.png`],
  [`${LONG}.jpeg`, "image/jpeg", `${LONG.slice(0, 115)}.jpeg`],
  [`${LONG} v1.25`, "image/png", `${LONG.slice(0, 116)}.png`],
  [`${LONG}.xyz`, "application/octet-stream", `${LONG.slice(0, 116)}.xyz`],
  ["🎉".repeat(100), "image/png", `${"🎉".repeat(58)}.png`],
  // A path, and letters that turn the direction of the text.
  ["/Users/alice/秘密/現場 2026.12.24", "image/png", "現場 2026.12.24.png"],
  ["C:\\Users\\bob\\契約書 No.5", "application/pdf", "契約書 No.5.pdf"],
  ["配置図\u202e v1.2", "image/svg+xml", "配置図 v1.2.svg"],
  ["../図\u2066.png", "image/png", "図.png"],
];

// ---------------------------------------------------------------------------
// 1. Shared helpers: filename, RFC 5987 Content-Disposition, URL allowlist
// ---------------------------------------------------------------------------
describe("media-download shared helpers", () => {
  test("safeDownloadFilename strips directories, control chars, bidi overrides, leading dots, and completes MIME ext", () => {
    expect(safeDownloadFilename("/Users/alice/secret/設計図.png", "image/png")).toBe("設計図.png");
    expect(safeDownloadFilename("C:\\Users\\bob\\private\\report.pdf", "application/pdf")).toBe("report.pdf");
    expect(safeDownloadFilename("スクリーンショット", "image/png")).toBe("スクリーンショット.png");
    expect(safeDownloadFilename("demo-screen-specimen.png（今の画面・UI 標本）", "image/png")).toBe(
      "demo-screen-specimen.png（今の画面・UI 標本）.png",
    );
    expect(safeDownloadFilename("evil\r\nX-Injected: 1\0.png", "image/png")).toBe("evil X-Injected_ 1.png");
    expect(safeDownloadFilename("..hidden", "image/webp")).toBe("hidden.webp");
    expect(safeDownloadFilename("...", "image/jpeg")).toBe("attachment.jpg");
    expect(safeDownloadFilename("", "video/mp4")).toBe("attachment.mp4");
    expect(safeDownloadFilename("   ", null)).toBe("attachment");
    expect(safeDownloadFilename("name\u202Egpj.exe", "image/png")).toBe("name gpj.exe");
    expect(mimeToExtension("image/png; charset=binary")).toBe(".png");
    expect(mimeToExtension("application/pdf")).toBe(".pdf");
    expect(mimeToExtension("unknown/type")).toBe("");
  });

  test("a name gets the type's extension unless it ends in one there is", () => {
    const rows: typeof NAMES = [...NAMES, ...same(["data.xyz", "archive.tar.gz", "現場 2026.12.24"], null), ["", "video/mp4", "attachment.mp4"], [" \u3000", null, "attachment"]];
    const given = rows.map((row) => row[2]);
    expect(rows.map(([name, mime]) => safeDownloadFilename(name, mime))).toEqual(given);
    // The name it gave is one it leaves alone, and the one the download header carries.
    expect(rows.map(([, mime, name]) => safeDownloadFilename(name, mime))).toEqual(given);
    expect(rows.map(([name, mime]) => parseContentDispositionFilename(contentDispositionAttachment(name, mime)))).toEqual(given);
  });

  test("contentDispositionAttachment emits RFC 5987 header with zero CRLF injection and Japanese support", () => {
    const jp = contentDispositionAttachment("日本語ファイル.png", "image/png");
    expect(jp).toBe('attachment; filename="attachment.png"; filename*=UTF-8\'\'%E6%97%A5%E6%9C%AC%E8%AA%9E%E3%83%95%E3%82%A1%E3%82%A4%E3%83%AB.png');
    expect(jp).not.toMatch(/[\r\n]/);

    const ascii = contentDispositionAttachment("screen-shot.png", "image/png");
    expect(ascii).toBe('attachment; filename="screen-shot.png"; filename*=UTF-8\'\'screen-shot.png');

    const injected = contentDispositionAttachment("/var/secret/a\r\nSet-Cookie: pwn=1; b.png", "image/png");
    expect(injected).not.toMatch(/[\r\n]/);
    expect(injected).not.toContain("/var/secret/");
    expect(injected).toContain('attachment; filename="');
    expect(injected).toContain("filename*=UTF-8''");
  });

  test("resolveDownloadTarget allows only canonical same-origin media routes, same-origin blob:, and safe data: URLs", () => {
    const id = "0123456789abcdef0123456789abcdef";
    const origin = "http://127.0.0.1:4177";

    // Canonical server routes -> appends ?download=1 without duplication and preserves query/hash
    expect(resolveDownloadTarget(`/api/media/${id}`, "写真.png", "image/png", origin)).toEqual({
      href: `/api/media/${id}?download=1`,
      filename: "写真.png",
    });
    expect(resolveDownloadTarget(`/api/media/${id}?v=2#sec`, "写真", "image/png", origin)).toEqual({
      href: `/api/media/${id}?v=2&download=1#sec`,
      filename: "写真.png",
    });
    expect(resolveDownloadTarget(`/api/media/${id}?download=1#top`, "photo.png", "image/png", origin)).toEqual({
      href: `/api/media/${id}?download=1#top`,
      filename: "photo.png",
    });
    expect(resolveDownloadTarget(`/api/history-media/${id}`, "h.jpg", "image/jpeg", origin)?.href).toBe(
      `/api/history-media/${id}?download=1`,
    );
    expect(resolveDownloadTarget(`/api/agent/attachment/${id}`, "a.pdf", "application/pdf", origin)?.href).toBe(
      `/api/agent/attachment/${id}?download=1`,
    );
    expect(resolveDownloadTarget(`/api/comment/attachment/${id}`, "c.webp", "image/webp", origin)?.href).toBe(
      `/api/comment/attachment/${id}?download=1`,
    );
    expect(resolveDownloadTarget(`/api/inbox/attachments/${id}`, "i.png", "image/png", origin)?.href).toBe(
      `/api/inbox/attachments/${id}?download=1`,
    );
    expect(resolveDownloadTarget("/api/sandbox-media/demo-screen-specimen", "spec.png", "image/png", origin)?.href).toBe(
      "/api/sandbox-media/demo-screen-specimen?download=1",
    );
    expect(resolveDownloadTarget(`${origin}/api/media/${id}`, "same.png", "image/png", origin)?.href).toBe(
      `/api/media/${id}?download=1`,
    );

    // Same-origin blob: URL (no ?download=1 appended)
    const blobTarget = resolveDownloadTarget(`blob:${origin}/550e8400-e29b-41d4-a716-446655440000`, "clip", "image/png", origin);
    expect(blobTarget).toEqual({
      href: `blob:${origin}/550e8400-e29b-41d4-a716-446655440000`,
      filename: "clip.png",
    });

    // Safe data: URLs (raster images, video, audio, PDF)
    expect(resolveDownloadTarget("data:image/png;base64,iVBORw0KGgo=", "inline", null, origin)).toEqual({
      href: "data:image/png;base64,iVBORw0KGgo=",
      filename: "inline.png",
    });
    expect(resolveDownloadTarget("data:application/pdf;base64,JVBERi0=", "doc", null, origin)?.filename).toBe("doc.pdf");
    expect(resolveDownloadTarget("data:audio/wav;base64,UklGRg==", "voice", null, origin)?.filename).toBe("voice.wav");
    expect(resolveDownloadTarget("data:video/mp4;base64,AAAA", "vid", null, origin)?.filename).toBe("vid.mp4");

    // Denied URLs (XSS, external origins, traversal, non-media routes)
    const denied = [
      "",
      "   ",
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "data:text/html,<script>alert(1)</script>",
      "data:text/html;base64,PHNjcmlwdD4=",
      "data:image/svg+xml,<svg onload=alert(1)>",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "data:application/xhtml+xml,<html/>",
      "https://evil.example/api/media/" + id,
      "//evil.example/api/media/" + id,
      `blob:https://evil.example/550e8400-e29b-41d4-a716-446655440000`,
      "/api/queue",
      "/api/media/not-a-32-hex-id",
      `/api/sandbox-media/../../etc/passwd`,
      `/api/media/${id}\r\nX-Test: 1`,
    ];
    for (const bad of denied) {
      expect(resolveDownloadTarget(bad, "x.png", "image/png", origin)).toBeNull();
    }

    expect(isDownloadRequested(new URL("http://127.0.0.1/api/media/x?download=1"))).toBe(true);
    expect(isDownloadRequested(new URL("http://127.0.0.1/api/media/x?download=0"))).toBe(false);
    expect(isDownloadRequested(new URL("http://127.0.0.1/api/media/x"))).toBe(false);

    // parseContentDispositionFilename (RFC 5987 UTF-8 + ASCII fallback + sanitization)
    expect(
      parseContentDispositionFilename(
        'attachment; filename="attachment.png"; filename*=UTF-8\'\'%E8%A8%AD%E8%A8%88%E3%83%AC%E3%83%93%E3%83%A5%E3%83%BC_%E6%A8%99%E6%9C%AC.png',
        "image/png",
      ),
    ).toBe("設計レビュー_標本.png");
    expect(parseContentDispositionFilename('attachment; filename="demo-preview.mp4"', "video/mp4")).toBe("demo-preview.mp4");
    expect(parseContentDispositionFilename("inline", "image/png")).toBeNull();
    expect(parseContentDispositionFilename(null, "image/png")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 2. Server endpoints: ?download=1 across all media & attachment routes
// ---------------------------------------------------------------------------
describe("server ?download=1 endpoints", () => {
  let workDir: string;
  let pngPath: string;
  let noExtPath: string;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), "swipedeck-dl-unit-"));
    pngPath = join(workDir, "設計レビュー_画面.png");
    noExtPath = join(workDir, "raw.png");
    writeFileSync(pngPath, TINY_PNG);
    writeFileSync(noExtPath, TINY_PNG);
  });

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  test("/api/media/:id, /api/comment/attachment/:id, /api/agent/attachment/:id, /api/inbox/attachments/:id, /api/sandbox-media/:id", async () => {
    const inboxToken = "dl-test-inbox-token-0123456789abcdef0123456789";
    const { server, app } = startServer({
      host: "127.0.0.1",
      port: 0,
      demoMode: false,
      liveEnabled: true,
      providers: "inbox",
      inboxStorePath: null,
      historyStorePath: null,
      lexiconPath: null,
      railPrefsPath: null,
      questionGatePath: null,
      chatAttachmentsDir: null,
      historyMediaDir: null,
      botReplyAttachmentsStorePath: null,
      chatReadStatePath: null,
      inboxChannelsPath: null,
      agentActivityPath: null,
      webPush: null,
      inboxToken,
      mediaPolicy: buildMediaPolicy({ roots: [workDir] }),
      publicDir: join(ROOT, "public"),
      allowedHosts: buildAllowedHosts("127.0.0.1,localhost"),
    });
    const token = app.token;
    const base = `http://127.0.0.1:${server.port}`;

    try {
      // Grab HttpOnly session cookie from GET /
      const rootRes = await fetch(`${base}/`);
      expect(rootRes.status).toBe(200);
      const setCookie = rootRes.headers.get("set-cookie") ?? "";
      const cookieMatch = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(setCookie);
      expect(cookieMatch).not.toBeNull();
      const sessionCookie = `${SESSION_COOKIE_NAME}=${cookieMatch![1]!}`;

      // 1) /api/media/:id via inbox ask with Japanese media file + path-like display name
      const askRes = await fetch(`${base}/api/inbox/asks`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${inboxToken}`,
        },
        body: JSON.stringify({
          agent: "DesignBot",
          title: "Download check",
          question: "Check download",
          options: [{ label: "OK" }, { label: "NO" }],
          media: [
            { path: pngPath, name: "/Users/secret/path/設計レビュー_画面" },
          ],
        }),
      });
      expect(askRes.status).toBe(201);

      const qRes = await fetch(`${base}/api/queue`);
      expect(qRes.status).toBe(200);
      const qJson = (await qRes.json()) as { cards: Card[] };
      const mediaUrl = qJson.cards[0]?.media[0]?.url;
      expect(mediaUrl).toMatch(/^\/api\/media\/[0-9a-f]{32}$/);

      // Normal inline GET
      const inlineRes = await fetch(`${base}${mediaUrl}`);
      expect(inlineRes.status).toBe(200);
      expect(inlineRes.headers.get("content-disposition")).toBe("inline");
      expect(inlineRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(inlineRes.headers.get("content-security-policy")).toContain("sandbox");
      expect(sha256(new Uint8Array(await inlineRes.arrayBuffer()))).toBe(sha256(TINY_PNG));

      // ?download=1 with hostile query filename override -> MUST ignore query params & strip directory path & append .png
      const dlRes = await fetch(`${base}${mediaUrl}?download=1&filename=evil.exe&name=hack.html`);
      expect(dlRes.status).toBe(200);
      const cd = dlRes.headers.get("content-disposition") ?? "";
      expect(cd).toContain('attachment; filename="attachment.png"');
      expect(cd).toContain(`filename*=UTF-8''${encodeURIComponent("設計レビュー_画面.png")}`);
      expect(cd).not.toContain("evil.exe");
      expect(cd).not.toContain("hack.html");
      expect(cd).not.toContain("/Users/secret");
      expect(dlRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(dlRes.headers.get("content-security-policy")).toContain("sandbox");
      expect(dlRes.headers.get("cache-control")).toBe("private, max-age=600");
      expect(sha256(new Uint8Array(await dlRes.arrayBuffer()))).toBe(sha256(TINY_PNG));

      // HEAD ?download=1
      const headDl = await fetch(`${base}${mediaUrl}?download=1`, { method: "HEAD" });
      expect(headDl.status).toBe(200);
      expect(headDl.headers.get("content-disposition")).toContain("attachment;");
      expect(headDl.headers.get("content-length")).toBe(String(TINY_PNG.byteLength));

      // Range ?download=1
      const rangeDl = await fetch(`${base}${mediaUrl}?download=1`, { headers: { Range: "bytes=0-7" } });
      expect(rangeDl.status).toBe(206);
      expect(rangeDl.headers.get("content-disposition")).toContain("attachment;");
      expect(rangeDl.headers.get("content-range")).toBe(`bytes 0-7/${TINY_PNG.byteLength}`);
      expect((await rangeDl.arrayBuffer()).byteLength).toBe(8);

      // 2) /api/comment/attachment/:id & /api/inbox/attachments/:id
      const form = new FormData();
      form.append("file", new File([TINY_PNG], "コメント画像.png", { type: "image/png" }));
      const upComment = await fetch(`${base}/api/comment/attachment`, {
        method: "POST",
        headers: {
          Origin: base,
          "X-SwipeDeck-Token": token,
        },
        body: form,
      });
      expect(upComment.status).toBe(201);
      const upJson = (await upComment.json()) as { attachment: { id: string; url: string } };
      const commentAttUrl = upJson.attachment.url;
      expect(commentAttUrl).toMatch(/^\/api\/comment\/attachment\/[0-9a-f]{32}$/);

      // Unauthenticated -> 401 (both normal and ?download=1)
      expect((await fetch(`${base}${commentAttUrl}?download=1`)).status).toBe(401);
      expect((await fetch(`${base}${commentAttUrl}?download=1`, { headers: { Authorization: "Bearer wrong" } })).status).toBe(401);

      // Authenticated with HttpOnly session cookie: inline normally, attachment with ?download=1
      const commentInline = await fetch(`${base}${commentAttUrl}`, { headers: { Cookie: sessionCookie } });
      expect(commentInline.status).toBe(200);
      expect(commentInline.headers.get("content-disposition")).toBe("inline");

      const commentDl = await fetch(`${base}${commentAttUrl}?download=1&filename=spoof.exe`, {
        headers: { Cookie: sessionCookie },
      });
      expect(commentDl.status).toBe(200);
      const commentCd = commentDl.headers.get("content-disposition") ?? "";
      expect(commentCd).toContain('attachment; filename="attachment.png"');
      expect(commentCd).toContain(`filename*=UTF-8''${encodeURIComponent("コメント画像.png")}`);
      expect(commentCd).not.toContain("spoof.exe");
      expect(commentDl.headers.get("x-content-type-options")).toBe("nosniff");
      expect(commentDl.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(sha256(new Uint8Array(await commentDl.arrayBuffer()))).toBe(sha256(TINY_PNG));

      // HEAD + Range with Bearer auth on /api/inbox/attachments/:id?download=1
      const inboxAttUrl = `/api/inbox/attachments/${upJson.attachment.id}`;
      expect((await fetch(`${base}${inboxAttUrl}?download=1`)).status).toBe(401);
      const inboxDlHead = await fetch(`${base}${inboxAttUrl}?download=1`, {
        method: "HEAD",
        headers: { Authorization: `Bearer ${inboxToken}` },
      });
      expect(inboxDlHead.status).toBe(200);
      expect(inboxDlHead.headers.get("content-disposition")).toContain("attachment;");

      // 3) /api/agent/attachment/:id
      const agentForm = new FormData();
      agentForm.append("file", new File([TINY_PNG], "チャット添付.png", { type: "image/png" }));
      const upAgent = await fetch(`${base}/api/agent/attachment`, {
        method: "POST",
        headers: {
          Origin: base,
          "X-SwipeDeck-Token": token,
        },
        body: agentForm,
      });
      expect(upAgent.status).toBe(201);
      const agentJson = (await upAgent.json()) as { attachment: { id: string; url: string } };
      const agentAttUrl = agentJson.attachment.url;
      expect(agentAttUrl).toMatch(/^\/api\/agent\/attachment\/[0-9a-f]{32}$/);

      // Unauthenticated -> 401
      expect((await fetch(`${base}${agentAttUrl}?download=1`)).status).toBe(401);
      // Authenticated -> inline without ?download=1, attachment with ?download=1
      const agentInline = await fetch(`${base}${agentAttUrl}`, { headers: { Cookie: sessionCookie } });
      expect(agentInline.status).toBe(200);
      expect(agentInline.headers.get("content-disposition")).toBe("inline");

      const agentDl = await fetch(`${base}${agentAttUrl}?download=1&filename=evil.bat`, {
        headers: { Cookie: sessionCookie },
      });
      expect(agentDl.status).toBe(200);
      const agentCd = agentDl.headers.get("content-disposition") ?? "";
      expect(agentCd).toContain(`filename*=UTF-8''${encodeURIComponent("チャット添付.png")}`);
      expect(agentCd).not.toContain("evil.bat");
      expect(agentDl.headers.get("x-content-type-options")).toBe("nosniff");
      expect(sha256(new Uint8Array(await agentDl.arrayBuffer()))).toBe(sha256(TINY_PNG));

      // 4) /api/sandbox-media/:id?download=1 across PNG, SVG, PDF, WAV, MP4
      for (const [id, expectedFile] of [
        ["demo-screen-specimen", "demo-screen-specimen.png"],
        ["specimen-grid", "specimen-grid.svg"],
        ["demo-spec-pdf", "layout-review-spec.pdf"],
        ["demo-audio", "voice-brief.wav"],
        ["demo-video", "demo-preview.mp4"],
      ] as const) {
        const inlineSandbox = await fetch(`${base}/api/sandbox-media/${id}`);
        expect(inlineSandbox.status).toBe(200);
        expect(inlineSandbox.headers.get("content-disposition")).toBe("inline");

        const dlSandbox = await fetch(`${base}/api/sandbox-media/${id}?download=1&filename=override.exe`);
        expect(dlSandbox.status).toBe(200);
        const sbCd = dlSandbox.headers.get("content-disposition") ?? "";
        expect(sbCd).toBe(`attachment; filename="${expectedFile}"; filename*=UTF-8''${expectedFile}`);
        expect(sbCd).not.toContain("override.exe");
        expect(dlSandbox.headers.get("x-content-type-options")).toBe("nosniff");

        const sbHead = await fetch(`${base}/api/sandbox-media/${id}?download=1`, { method: "HEAD" });
        expect(sbHead.status).toBe(200);
        expect(sbHead.headers.get("content-disposition")).toContain(`filename="${expectedFile}"`);

        const sbRange = await fetch(`${base}/api/sandbox-media/${id}?download=1`, { headers: { Range: "bytes=0-15" } });
        expect(sbRange.status).toBe(206);
        expect(sbRange.headers.get("content-disposition")).toContain(`filename="${expectedFile}"`);
      }
    } finally {
      server.stop(true);
    }
  });

  test("?download=1 completes a name that ends in no extension there is", async () => {
    const { server, app } = startServer({
      host: "127.0.0.1", port: 0, demoMode: true, mediaPolicy: buildMediaPolicy({ roots: [workDir] }),
      publicDir: join(ROOT, "public"), allowedHosts: buildAllowedHosts("127.0.0.1,localhost"), log: () => {},
    });
    const got: string[][] = [], due: string[][] = [];
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const cookie = (await fetch(`${base}/`)).headers.get("set-cookie")!.split(";")[0]!;
      for (const [i, [name, mime, given]] of NAMES.entries()) {
        const ext = Object.keys(MEDIA_TYPES).find((e) => MEDIA_TYPES[e] === mime);
        if (!ext) continue;
        const path = join(workDir, `row-${i}${ext}`);
        writeFileSync(path, TINY_PNG);
        const res = await fetch(`${base}/api/media/${app.registry.register(path, name)!.id}?download=1`, { headers: { cookie } });
        got.push([name, parseContentDispositionFilename(res.headers.get("content-disposition")) ?? `${res.status}`]);
        due.push([name, given]);
      }
    } finally {
      await server.stop(true);
    }
    expect(due.length).toBeGreaterThan(25);
    expect(got).toEqual(due);
  });

  test("/api/history-media/:id?download=1 returns RFC 5987 attachment, ignores query overrides, preserves HEAD/Range & headers", async () => {
    const store = new HistoryMediaStore({ dir: join(workDir, "history-media") });
    const pdfRenderer = new PdfRenderer();
    const policy = buildMediaPolicy({ roots: [workDir] });
    const reg = new MediaRegistry(policy);
    const entry = reg.register(pngPath, "履歴画像");
    expect(entry).not.toBeNull();

    await store.capture(
      {
        historyId: "hist-542-1",
        agent: "DesignBot",
        answeredAt: Date.now(),
        media: [{ id: entry!.id, kind: "image", name: "/secret/dir/履歴画像", aspect: 1, mime: "image/png", url: `/api/media/${entry!.id}` }],
      },
      () => ({ type: "file", realPath: entry!.realPath, mime: entry!.mime, size: entry!.size }),
    );
    await store.whenIdle();
    const view = store.view("hist-542-1");
    expect(view.media?.length).toBe(1);
    const histId = view.media![0]!.id;

    // Normal inline
    const inlineUrl = new URL(`http://127.0.0.1/api/history-media/${histId}`);
    const inlineRes = await serveHistoryMedia(histId, new Request(inlineUrl), inlineUrl, store, pdfRenderer);
    expect(inlineRes.status).toBe(200);
    expect(inlineRes.headers.get("content-disposition")).toBe("inline");

    // ?download=1 with hostile query override
    const dlUrl = new URL(`http://127.0.0.1/api/history-media/${histId}?download=1&filename=evil.exe`);
    const dlRes = await serveHistoryMedia(histId, new Request(dlUrl), dlUrl, store, pdfRenderer);
    expect(dlRes.status).toBe(200);
    const cd = dlRes.headers.get("content-disposition") ?? "";
    expect(cd).toContain('attachment; filename="attachment.png"');
    expect(cd).toContain(`filename*=UTF-8''${encodeURIComponent("履歴画像.png")}`);
    expect(cd).not.toContain("/secret/dir");
    expect(cd).not.toContain("evil.exe");
    expect(dlRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(dlRes.headers.get("content-security-policy")).toContain("sandbox");
    expect(sha256(new Uint8Array(await dlRes.arrayBuffer()))).toBe(sha256(TINY_PNG));

    // HEAD ?download=1
    const headRes = await serveHistoryMedia(histId, new Request(dlUrl, { method: "HEAD" }), dlUrl, store, pdfRenderer);
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-disposition")).toContain("attachment;");

    // Range ?download=1
    const rangeRes = await serveHistoryMedia(
      histId,
      new Request(dlUrl, { headers: { Range: "bytes=0-3" } }),
      dlUrl,
      store,
      pdfRenderer,
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-disposition")).toContain("attachment;");
    expect((await rangeRes.arrayBuffer()).byteLength).toBe(4);
  });

  test("every ?download=1 route names the whole file's size in X-SwipeDeck-Length, only for a full download", async () => {
    expect(DOWNLOAD_LENGTH_HEADER).toBe("X-SwipeDeck-Length");
    const kotlin = readFileSync(join(ROOT, "android/app/src/main/java/com/ximanuki/swipedeck/AndroidMediaBridge.kt"), "utf8");
    expect(kotlin).toContain(`DOWNLOAD_LENGTH_HEADER = "${DOWNLOAD_LENGTH_HEADER}"`);

    const inboxToken = "length-header-inbox-token-".padEnd(44, "L");
    const { server, app } = startServer({
      host: "127.0.0.1",
      port: 0,
      providers: "inbox",
      inboxStorePath: null,
      historyStorePath: null,
      chatAttachmentsDir: null,
      historyMediaDir: null,
      webPush: null,
      inboxToken,
      mediaPolicy: buildMediaPolicy({ roots: [workDir] }),
      publicDir: join(ROOT, "public"),
      allowedHosts: buildAllowedHosts("127.0.0.1,localhost"),
    });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const { ask } = app.inbox!.create({
        agent: "SizeBot",
        title: "t",
        decide: "d",
        options: [{ label: "ok" }],
        media: [{ path: pngPath, name: "a.png" }],
      });
      const card = app.inbox!.pendingCards().find((c) => c.id === ask.cardId)!;
      const form = new FormData();
      form.append("file", new File([TINY_PNG], "b.png", { type: "image/png" }));
      const up = await fetch(`${base}/api/comment/attachment`, { method: "POST", headers: { Origin: base, "X-SwipeDeck-Token": app.token }, body: form });
      const { attachment } = (await up.json()) as { attachment: { id: string; url: string } };
      const auth = { Authorization: `Bearer ${inboxToken}` };

      const store = new HistoryMediaStore({ dir: join(workDir, "history-length") });
      const entry = new MediaRegistry(buildMediaPolicy({ roots: [workDir] })).register(pngPath, "a.png")!;
      await store.capture(
        { historyId: "hist-length", agent: "SizeBot", answeredAt: 1, media: [{ id: entry.id, kind: "image", name: "a.png", aspect: 1, mime: "image/png", url: `/api/media/${entry.id}` }] },
        () => ({ type: "file", realPath: entry.realPath, mime: entry.mime, size: entry.size }),
      );
      await store.whenIdle();
      const historyId = store.view("hist-length").media![0]!.id;
      const pdf = new PdfRenderer();

      const routes: [string, (query: string, init?: RequestInit) => Promise<Response>][] = [
        ["media", (q, init) => fetch(`${base}${card.media[0]!.url}${q}`, init)],
        ["comment attachment", (q, init = {}) => fetch(`${base}${attachment.url}${q}`, { ...init, headers: { ...auth, ...(init.headers as object) } })],
        ["inbox attachment", (q, init = {}) => fetch(`${base}/api/inbox/attachments/${attachment.id}${q}`, { ...init, headers: { ...auth, ...(init.headers as object) } })],
        ["sample media", (q, init) => fetch(`${base}/api/sandbox-media/demo-spec-pdf${q}`, init)],
        ["history media", (q, init) => {
          const url = new URL(`http://127.0.0.1/api/history-media/${historyId}${q}`);
          return serveHistoryMedia(historyId, new Request(url, init), url, store, pdf);
        }],
      ];
      for (const [what, get] of routes) {
        const full = await get("?download=1");
        const size = (await full.arrayBuffer()).byteLength;
        expect([what, full.status, full.headers.get(DOWNLOAD_LENGTH_HEADER)]).toEqual([what, 200, String(size)]);
        expect([what, full.headers.get("content-length") ?? String(size)]).toEqual([what, String(size)]);
        const head = await get("?download=1", { method: "HEAD" });
        expect([what, head.headers.get(DOWNLOAD_LENGTH_HEADER)]).toEqual([what, String(size)]);
        // A part is shorter than the file, so it does not claim the file's size as its own.
        const part = await get("?download=1", { headers: { Range: "bytes=0-7" } });
        expect([what, part.status, part.headers.get("content-length") ?? "8", part.headers.get(DOWNLOAD_LENGTH_HEADER)]).toEqual([what, 206, "8", null]);
        expect([what, (await get("")).headers.get(DOWNLOAD_LENGTH_HEADER)]).toEqual([what, null]);
      }
    } finally {
      server.stop(true);
    }
  });

  test("serveChatAttachment honors ?download=1 directly in memory mode too", async () => {
    const store = new ChatAttachmentStore({ dir: null });
    const saved = await store.save({ fileName: "直接テスト.png", declaredMime: "image/png", bytes: TINY_PNG });
    const inlineRes = serveChatAttachment(saved.id, new Request(`http://127.0.0.1/api/agent/attachment/${saved.id}`), store);
    expect(inlineRes.headers.get("content-disposition")).toBe("inline");

    const dlRes = serveChatAttachment(
      saved.id,
      new Request(`http://127.0.0.1/api/agent/attachment/${saved.id}?download=1&filename=nope.exe`),
      store,
    );
    expect(dlRes.headers.get("content-disposition")).toContain(`filename*=UTF-8''${encodeURIComponent("直接テスト.png")}`);
    expect(dlRes.headers.get("content-disposition")).not.toContain("nope.exe");
  });
});

// ---------------------------------------------------------------------------
// 3. FullscreenController client behavior (#fsDownload & #fsShare + real completion toasts)
// ---------------------------------------------------------------------------
describe("FullscreenController save & share actions", () => {
  let dom: InstalledDom;
  let fsMod: typeof import("../../src/client/fullscreen");
  let mediaActions: typeof import("../../src/client/media-actions");
  let i18n: typeof import("../../src/client/i18n");
  let activeCtrl: InstanceType<typeof import("../../src/client/fullscreen").FullscreenController> | null = null;
  const origFetch = globalThis.fetch;

  beforeAll(async () => {
    dom = installMiniDom({ language: "ja-JP" });
    const g = globalThis as Record<string, unknown>;
    g.innerWidth = 1440;
    g.innerHeight = 900;
    g.addEventListener = () => {};
    g.removeEventListener = () => {};
    g.setTimeout = setTimeout;
    g.clearTimeout = clearTimeout;
    if (!g.location) {
      g.location = { origin: "http://127.0.0.1:4177", href: "http://127.0.0.1:4177/" };
    }
    fsMod = await import("../../src/client/fullscreen");
    mediaActions = await import("../../src/client/media-actions");
    i18n = await import("../../src/client/i18n");
  });

  afterAll(() => {
    globalThis.fetch = origFetch;
    dom.restore();
  });

  afterEach(() => {
    activeCtrl?.close();
    activeCtrl = null;
    globalThis.fetch = origFetch;
    mediaActions.clearPendingMediaBridgeRequests();
    const w = window as unknown as Record<string, unknown>;
    delete w.showSaveFilePicker;
    delete w.SwipedeckMedia;
    delete w.SwipedeckAndroid;
    const nav = navigator as unknown as Record<string, unknown>;
    delete nav.share;
    delete nav.canShare;
    delete nav.clipboard;
    delete (globalThis as Record<string, unknown>).ClipboardItem;
    i18n.resetLocaleForTests();
  });

  function makeViewer() {
    const mk = (tag: string, id?: string) => {
      const el = document.createElement(tag) as unknown as MiniElement;
      if (id) el.id = id;
      el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 60, width: 400, height: 60, x: 0, y: 0 });
      return el;
    };
    const root = mk("div", "fs");
    root.hidden = true;
    const stage = mk("div", "fsStage");
    const zoom = mk("div", "fsZoom");
    const frame = mk("div", "fsFrame");
    const hudTop = mk("div", "fsHudTop");
    const hudBot = mk("div", "fsHudBot");
    const navRow = mk("div", "fsNavRow");
    const counter = mk("span", "fsCounter");
    const kindBadge = mk("span", "fsKind");
    const title = mk("span", "fsTitle");
    const shareBtn = mk("button", "fsShare");
    shareBtn.hidden = true;
    const downloadBtn = mk("button", "fsDownload");
    downloadBtn.hidden = true;
    const closeBtn = mk("button", "fsClose");
    const prevBtn = mk("button", "fsPrev");
    const nextBtn = mk("button", "fsNext");
    const strip = mk("div", "fsStrip");
    const hint = mk("span", "fsHint");
    const rotateBtn = mk("button", "fsRotate");
    const compareBtn = mk("button", "fsCompare");
    const zoomResetBtn = mk("button", "fsZoomReset");
    const zoomVal = mk("b", "fsZoomVal");
    const nativeFsBtn = mk("button", "fsNativeFs");
    const hudToggleBtn = mk("button", "fsHudToggle");
    const copyToast = mk("div", "copyToast");
    copyToast.hidden = true;

    zoom.appendChild(frame);
    stage.appendChild(zoom);
    hudTop.append(counter, kindBadge, title, shareBtn, downloadBtn, hudToggleBtn, nativeFsBtn, closeBtn);
    hudBot.append(navRow, strip, hint, compareBtn, rotateBtn, zoomResetBtn);
    root.append(stage, hudTop, hudBot);
    document.body.replaceChildren(copyToast as unknown as Node, root as unknown as Node);

    const ctrl = new fsMod.FullscreenController({
      root: root as unknown as HTMLElement,
      stage: stage as unknown as HTMLElement,
      zoom: zoom as unknown as HTMLElement,
      frame: frame as unknown as HTMLElement,
      hudTop: hudTop as unknown as HTMLElement,
      hudBot: hudBot as unknown as HTMLElement,
      navRow: navRow as unknown as HTMLElement,
      counter: counter as unknown as HTMLElement,
      kindBadge: kindBadge as unknown as HTMLElement,
      title: title as unknown as HTMLElement,
      closeBtn: closeBtn as unknown as HTMLButtonElement,
      prevBtn: prevBtn as unknown as HTMLButtonElement,
      nextBtn: nextBtn as unknown as HTMLButtonElement,
      strip: strip as unknown as HTMLElement,
      hint: hint as unknown as HTMLElement,
      rotateBtn: rotateBtn as unknown as HTMLButtonElement,
      compareBtn: compareBtn as unknown as HTMLButtonElement,
      zoomResetBtn: zoomResetBtn as unknown as HTMLButtonElement,
      zoomVal: zoomVal as unknown as HTMLElement,
      nativeFsBtn: nativeFsBtn as unknown as HTMLButtonElement,
      hudToggleBtn: hudToggleBtn as unknown as HTMLButtonElement,
      shareBtn: shareBtn as unknown as HTMLButtonElement,
      downloadBtn: downloadBtn as unknown as HTMLButtonElement,
    });
    activeCtrl = ctrl;
    return { ctrl, root, shareBtn, downloadBtn, copyToast };
  }

  function makeCard(media: MediaAsset[]): Card {
    return {
      id: "card:dl",
      source: "sandbox",
      botName: "DesignBot",
      itemNumber: 542,
      title: "Download Card",
      gist: "",
      body: "",
      doneMeans: "",
      mode: "fixed",
      question: "Review",
      choices: { right: null, left: null, up: null, down: null },
      media,
      links: [],
      status: "open",
      kind: "review",
      layers: { plain: false, decide: "Review", terms: [], original: "" },
      questions: [],
      risk: { irreversible: false, suspected: false },
    };
  }

  const flushMicrotasks = async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };

  test("a file name keeps its last letters and its extension apart from the part that may be cut", async () => {
    const { fileNameNodes } = await import("../../src/client/clipboard");
    const parts = (name: string) => fileNameNodes(name).map((n) => n.textContent);
    expect(parts("before-after.png")).toEqual(["", "before-a", "fter.png"]);
    expect(parts("photo.jpg")).toEqual(["", "p", "hoto.jpg"]);
    // A dot that begins no extension.
    expect(parts("2. 撮り直した写真（確認済み）")).toEqual(["", "2. 撮り直した写真（確", "認済み）"]);
    // A letter and its marks, apart as a Mac writes them, stay together.
    expect(parts("研修ビデオ.png".normalize("NFD"))).toEqual(["", "研修", "ビデオ.png".normalize("NFD")]);
  });

  test("buildSaveFilePickerOptions safely builds types for known MIMEs and omits types for unknown ones", () => {
    const png = mediaActions.buildSaveFilePickerOptions("設計図.png", "image/png; charset=binary");
    expect(png.suggestedName).toBe("設計図.png");
    expect(png.types?.[0]?.accept).toEqual({ "image/png": [".png"] });

    const unknown = mediaActions.buildSaveFilePickerOptions("archive.custombin", "application/x-custom");
    expect(unknown.suggestedName).toBe("archive.custombin");
    expect(unknown.types).toBeUndefined();
  });

  test("showSaveFilePicker runs BEFORE fetch, shows toast ONLY after writable.close(), stays silent on AbortError, and errors on HTTP/write failure", async () => {
    const idA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const { ctrl, root, downloadBtn, copyToast } = makeViewer();
    const card = makeCard([
      { id: "1", kind: "image", name: "画面A.png", aspect: 1, mime: "image/png", url: `/api/media/${idA}` },
    ]);

    const order: string[] = [];
    let releaseClose!: () => void;
    const closeGate = new Promise<void>((r) => {
      releaseClose = r;
    });

    (window as unknown as Record<string, unknown>).showSaveFilePicker = async (opts: { suggestedName?: string }) => {
      order.push(`picker:${opts.suggestedName}`);
      return {
        name: "保存先_画面A.png",
        createWritable: async () => ({
          write: async () => {
            order.push("write");
          },
          close: async () => {
            order.push("close:start");
            await closeGate;
            order.push("close:end");
          },
        }),
      };
    };

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      order.push(`fetch:${String(input)}`);
      return new Response(TINY_PNG, { status: 200, headers: { "Content-Type": "image/png" } });
    }) as unknown as typeof fetch;

    i18n.setLocale("ja", { persist: false });
    ctrl.open(card, 0);
    expect(downloadBtn.hidden).toBe(false);
    expect(downloadBtn.getAttribute("data-download-url")).toBe(`/api/media/${idA}?download=1`);

    let rootClicked = false;
    root.addEventListener("click", () => {
      rootClicked = true;
    });
    downloadBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    expect(rootClicked).toBe(false);
    await flushMicrotasks();

    // Must NOT show any optimistic toast before writable.close() completes!
    expect(copyToast.hidden).toBe(true);
    expect(order[0]).toBe("picker:画面A.png");
    expect(order[1]).toBe(`fetch:/api/media/${idA}?download=1`);
    expect(order[2]).toBe("write");
    expect(order[3]).toBe("close:start");

    // Double-click while busy is ignored
    downloadBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flushMicrotasks();
    expect(order.filter((x) => x.startsWith("picker:")).length).toBe(1);

    // Complete writable.close() -> real completion toast appears
    releaseClose();
    await flushMicrotasks();
    expect(order[4]).toBe("close:end");
    expect(copyToast.hidden).toBe(false);
    expect(copyToast.textContent).toBe("保存しました（保存先_画面A.png）");

    // AbortError (user cancelled picker) -> completely silent (no toast change)
    copyToast.hidden = true;
    copyToast.textContent = "";
    (window as unknown as Record<string, unknown>).showSaveFilePicker = async () => {
      const err = new Error("User aborted");
      err.name = "AbortError";
      throw err;
    };
    downloadBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flushMicrotasks();
    expect(copyToast.hidden).toBe(true);
    expect(copyToast.textContent).toBe("");

    // HTTP 500 -> MUST NOT call createWritable and shows error toast (JA & EN)
    let writableCalledOn500 = false;
    (window as unknown as Record<string, unknown>).showSaveFilePicker = async () => ({
      name: "fail.png",
      createWritable: async () => {
        writableCalledOn500 = true;
        return { write: async () => {}, close: async () => {} };
      },
    });
    globalThis.fetch = (async () => new Response("server error", { status: 500 })) as unknown as typeof fetch;
    downloadBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flushMicrotasks();
    expect(writableCalledOn500).toBe(false);
    expect(copyToast.hidden).toBe(false);
    expect(copyToast.textContent).toBe("保存できませんでした（通信エラー）");

    i18n.setLocale("en", { persist: false });
    ctrl.refreshLocale();
    expect(downloadBtn.getAttribute("aria-label")).toBe("Save file");
    downloadBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flushMicrotasks();
    expect(copyToast.textContent).toBe("Save failed (connection error)");
  });

  test("Android app v0.5.0 or earlier: says to update, never a fake save or a clipboard write", async () => {
    const { ctrl, shareBtn, downloadBtn, copyToast } = makeViewer();
    const card = makeCard([
      { id: "1", kind: "image", name: "a.png", aspect: 1, mime: "image/png", url: `/api/media/${"a".repeat(32)}` },
    ]);
    let fetches = 0;
    let copies = 0;
    globalThis.fetch = (async () => {
      fetches++;
      return new Response(TINY_PNG, { status: 200, headers: { "Content-Type": "image/png" } });
    }) as unknown as typeof fetch;
    (globalThis as Record<string, unknown>).ClipboardItem = class {};
    (navigator as unknown as Record<string, unknown>).clipboard = { write: async () => { copies++; } };
    (window as unknown as Record<string, unknown>).SwipedeckAndroid = { openSettings() {} };
    i18n.setLocale("ja", { persist: false });
    ctrl.open(card, 0);
    expect(shareBtn.hidden).toBe(false);
    for (const btn of [downloadBtn, shareBtn]) {
      copyToast.textContent = "";
      btn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
      await flushMicrotasks();
      expect(copyToast.textContent).toBe("アプリを更新すると保存・共有できます");
      expect(btn.disabled).toBe(false);
    }
    expect([fetches, copies]).toEqual([0, 0]);
  });

  test("Android app: a file the bridge cannot take fails with a reason instead of a dropped blob download", async () => {
    const { ctrl, shareBtn, downloadBtn, copyToast } = makeViewer();
    const calls: string[] = [];
    (window as unknown as Record<string, unknown>).SwipedeckMedia = { saveMedia: () => calls.push("save"), shareMedia: () => calls.push("share") };
    i18n.setLocale("ja", { persist: false });
    ctrl.open(makeCard([
      { id: "1", kind: "image", name: "a.png", aspect: 1, mime: "image/png", url: "data:image/png;base64,iVBORw0KGgo=" },
    ]), 0);
    expect(shareBtn.hidden).toBe(true);
    downloadBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flushMicrotasks();
    expect(copyToast.textContent).toBe("保存できませんでした（対象外のファイル）");
    expect(calls).toEqual([]);
  });

  test("Android app that never answers: the button comes back, and choosing a folder for minutes is no timeout", async () => {
    const { ctrl, downloadBtn, copyToast } = makeViewer();
    const ids: string[] = [];
    (window as unknown as Record<string, unknown>).SwipedeckMedia = { saveMedia: (id: string) => ids.push(id), shareMedia() {} };
    const doc = document as unknown as Record<string, unknown>;
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    const waiting = new Map<number, () => void>();
    let next = 1_000_000;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms !== mediaActions.BUSY_RELEASE_MS) return (realSetTimeout as unknown as (...a: unknown[]) => unknown)(fn, ms, ...rest);
      waiting.set(++next, fn);
      return next;
    }) as unknown as typeof setTimeout;
    globalThis.clearTimeout = ((id: unknown) => {
      if (!waiting.delete(id as number)) realClearTimeout(id as Parameters<typeof clearTimeout>[0]);
    }) as typeof clearTimeout;
    const visibility = (state: string) => {
      doc.visibilityState = state;
      document.dispatchEvent(new MiniEvent("visibilitychange") as unknown as Event);
    };
    try {
      i18n.setLocale("ja", { persist: false });
      ctrl.open(makeCard([
        { id: "1", kind: "image", name: "a.png", aspect: 1, mime: "image/png", url: `/api/media/${"a".repeat(32)}` },
      ]), 0);
      copyToast.hidden = true;
      downloadBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
      expect(downloadBtn.disabled).toBe(true);

      // The folder picker covers the page: no clock runs at all.
      visibility("hidden");
      expect(waiting.size).toBe(0);
      visibility("visible");
      expect(waiting.size).toBe(1);

      // Nothing heard: the button works again, without calling the save a failure.
      [...waiting.values()][0]!();
      expect(downloadBtn.disabled).toBe(false);
      expect(copyToast.hidden).toBe(true);

      // A second tap runs beside the first; each result is still announced.
      downloadBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
      await flushMicrotasks();
      expect(ids.length).toBe(2);
      const cb = (window as unknown as { __swipedeckMediaCallback: (id: string, status: string, detail?: string) => void }).__swipedeckMediaCallback;
      cb(ids[0]!, "saved", "first.png");
      await flushMicrotasks();
      expect(copyToast.textContent).toBe("保存しました（first.png）");
      expect(downloadBtn.disabled).toBe(true);
      cb(ids[1]!, "error", "destination-error");
      await flushMicrotasks();
      expect(copyToast.textContent).toBe("保存できませんでした（保存先を使えません）");
      expect(downloadBtn.disabled).toBe(false);
      expect(waiting.size).toBe(0);
    } finally {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
      delete doc.visibilityState;
    }
  });

  test("Android SwipedeckMedia bridge handles saveMedia & shareMedia callbacks, also after the viewer closed", async () => {
    const idA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const { ctrl, shareBtn, downloadBtn, copyToast } = makeViewer();
    const calls: Array<{ kind: string; requestId: string; url: string; name: string; mime: string }> = [];
    (window as unknown as Record<string, unknown>).SwipedeckMedia = {
      saveMedia: (requestId: string, url: string, name: string, mime: string) => {
        calls.push({ kind: "save", requestId, url, name, mime });
      },
      shareMedia: (requestId: string, url: string, name: string, mime: string) => {
        calls.push({ kind: "share", requestId, url, name, mime });
      },
    };

    const card = makeCard([
      { id: "1", kind: "video", name: "デモ動画.mp4", aspect: 16 / 9, mime: "video/mp4", url: `/api/media/${idA}` },
    ]);
    i18n.setLocale("ja", { persist: false });
    ctrl.open(card, 0);

    // Even non-image video shows #fsShare when Android bridge exists
    expect(shareBtn.hidden).toBe(false);
    expect(shareBtn.getAttribute("data-share-mode")).toBe("android");
    expect(shareBtn.getAttribute("aria-label")).toBe("共有");

    // 1. saveMedia -> saved callback
    downloadBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flushMicrotasks();
    expect(calls.length).toBe(1);
    expect(calls[0]!.kind).toBe("save");
    expect(calls[0]!.url).toContain(`/api/media/${idA}?download=1`);
    expect(copyToast.hidden).toBe(true);

    const cb = (window as unknown as { __swipedeckMediaCallback: (id: string, status: string, detail?: string) => void })
      .__swipedeckMediaCallback;
    cb(calls[0]!.requestId, "saved", "デモ動画_保存済.mp4");
    await flushMicrotasks();
    expect(copyToast.hidden).toBe(false);
    expect(copyToast.textContent).toBe("保存しました（デモ動画_保存済.mp4）");

    // 2. saveMedia -> cancelled callback stays silent
    copyToast.hidden = true;
    copyToast.textContent = "";
    downloadBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flushMicrotasks();
    cb(calls[1]!.requestId, "cancelled", "");
    await flushMicrotasks();
    expect(copyToast.hidden).toBe(true);

    // 3. shareMedia -> shared callback shows real notification
    shareBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flushMicrotasks();
    expect(calls[2]!.kind).toBe("share");
    cb(calls[2]!.requestId, "shared", "デモ動画.mp4");
    await flushMicrotasks();
    expect(copyToast.hidden).toBe(false);
    expect(copyToast.textContent).toBe("共有シートを開きました");

    // 4. Close the viewer before the answer -> the result is still announced, once
    copyToast.hidden = true;
    copyToast.textContent = "";
    shareBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flushMicrotasks();
    ctrl.close();
    expect(shareBtn.hidden).toBe(true);
    expect(downloadBtn.hidden).toBe(true);
    cb(calls[3]!.requestId, "error", "destination-error");
    await flushMicrotasks();
    expect(copyToast.hidden).toBe(false);
    expect(copyToast.textContent).toBe("共有できませんでした");
    copyToast.hidden = true;
    cb(calls[3]!.requestId, "error", "destination-error");
    await flushMicrotasks();
    expect(copyToast.hidden).toBe(true);
  });

  /**
   * Saves and shares through the app's bridge on a page that can be hidden, with a clock of its own.
   * `answer(i, …)` is the app's reply to the i-th request; `told` is what was put up, in order.
   */
  async function offScreen(run: (io: {
    save: (name: string) => Promise<void>;
    share: (name: string) => Promise<void>;
    answer: (i: number, status: string, detail?: string) => Promise<void>;
    hide: () => void;
    show: () => void;
    tick: (ms: number) => void;
    up: () => string;
  }) => Promise<void>) {
    const jobs = await import("../../src/client/media-jobs");
    makeViewer();
    const toast = document.getElementById("copyToast") as unknown as MiniElement;
    const ids: string[] = [];
    (window as unknown as Record<string, unknown>).SwipedeckMedia = {
      saveMedia: (id: string) => ids.push(id),
      shareMedia: (id: string) => ids.push(id),
    };
    const doc = document as unknown as Record<string, unknown>;
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    let now = 0;
    let next = 0;
    const timers = new Map<number, { at: number; fn: () => void }>();
    globalThis.setTimeout = ((fn: () => void, ms = 0) => {
      timers.set(++next, { at: now + ms, fn });
      return next;
    }) as unknown as typeof setTimeout;
    globalThis.clearTimeout = ((id: number) => void timers.delete(id)) as unknown as typeof clearTimeout;
    const tick = (ms: number) => {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    };
    const visibility = (state: string) => {
      doc.visibilityState = state;
      document.dispatchEvent(new MiniEvent("visibilitychange") as unknown as Event);
    };
    const target = (name: string) => ({ href: `/api/media/${idOf("e")}?download=1&n=${name}`, filename: name });
    const asset = (name: string) => png("e", name);
    try {
      i18n.setLocale("ja", { persist: false });
      await run({
        save: async (name) => {
          void jobs.saveMedia(asset(name), target(name));
          await flushMicrotasks();
        },
        share: async (name) => {
          void jobs.shareMedia(asset(name), target(name), new AbortController().signal);
          await flushMicrotasks();
        },
        answer: async (i, status, detail = "") => {
          const w = window as unknown as { __swipedeckMediaCallback: (id: string, status: string, detail?: string) => void };
          w.__swipedeckMediaCallback(ids[i]!, status, detail);
          await flushMicrotasks();
        },
        hide: () => visibility("hidden"),
        show: () => visibility("visible"),
        tick,
        up: () => (toast.hidden ? "" : toast.textContent ?? ""),
      });
      // Nothing is left to say, and no notice comes up again.
      tick(60_000);
      visibility("hidden");
      visibility("visible");
      expect(toast.hidden).toBe(true);
    } finally {
      tick(60_000);
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
      delete doc.visibilityState;
    }
  }

  const SAVED = (name: string) => `保存しました（${name}）`;
  const FAILED = "保存できませんでした（通信エラー）";

  for (const [what, status, detail, words] of [
    ["success", "saved", "a.png", SAVED("a.png")],
    ["failure", "error", "io-error", FAILED],
  ] as const)
    test(`a ${what} that comes while the page is hidden is told once it is shown, for its whole time`, async () => {
      await offScreen(async (io) => {
        await io.save("a.png");
        io.hide();
        await io.answer(0, status, detail);
        io.tick(60_000);
        expect(io.up()).toBe("");
        io.show();
        expect(io.up()).toBe(words);
        io.tick(2_000);
        expect(io.up()).toBe(words);
        io.tick(2_000);
        expect(io.up()).toBe("");
      });
    });

  test("two results from off screen come one by one in their order, and a third lines up behind them", async () => {
    await offScreen(async (io) => {
      await io.save("a.png");
      await io.save("b.png");
      await io.save("c.png");
      io.hide();
      await io.answer(1, "saved", "b.png");
      await io.answer(0, "error", "io-error");
      io.show();
      expect(io.up()).toBe(SAVED("b.png"));
      io.tick(100);
      await io.answer(2, "saved", "c.png");
      expect(io.up()).toBe(SAVED("b.png"));
      io.tick(2_100);
      expect(io.up()).toBe(FAILED);
      // Away again in the middle of one: it is shown again, for its whole time.
      io.tick(1_000);
      io.hide();
      io.tick(60_000);
      io.show();
      expect(io.up()).toBe(FAILED);
      io.tick(3_400);
      expect(io.up()).toBe(FAILED);
      io.tick(100);
      expect(io.up()).toBe(SAVED("c.png"));
      io.tick(2_200);
      expect(io.up()).toBe("");
    });
  });

  test("with nothing waiting a new result replaces the notice that is up, as before", async () => {
    await offScreen(async (io) => {
      await io.save("a.png");
      await io.save("b.png");
      await io.answer(0, "saved", "a.png");
      await io.answer(1, "saved", "b.png");
      expect(io.up()).toBe(SAVED("b.png"));
      io.tick(2_200);
      expect(io.up()).toBe("");
    });
  });

  test("\"the share sheet is open\" is told on screen only: it neither waits nor cuts in", async () => {
    await offScreen(async (io) => {
      await io.share("a.png");
      io.hide();
      await io.answer(0, "shared", "a.png");
      io.show();
      expect(io.up()).toBe("");

      await io.share("b.png");
      await io.answer(1, "shared", "b.png");
      expect(io.up()).toBe("共有シートを開きました");

      await io.save("c.png");
      await io.share("d.png");
      io.hide();
      await io.answer(2, "saved", "c.png");
      io.show();
      await io.answer(3, "shared", "d.png");
      expect(io.up()).toBe(SAVED("c.png"));
      io.tick(2_200);
      expect(io.up()).toBe("");
    });
  });

  const idOf = (c: string) => c.repeat(32);
  const png =(c: string, name = `${c}.png`): MediaAsset => ({ id: c, kind: "image", name, aspect: 1, mime: "image/png", url: `/api/media/${idOf(c)}` });
  const press = async (btn: MiniElement) => {
    btn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flushMicrotasks();
  };
  const settle = () => new Promise((r) => setTimeout(r, 5));

  test("a save outlives the viewer: one notice wherever the user went, and the same file is never saved twice at once", async () => {
    const { ctrl, downloadBtn, shareBtn, copyToast } = makeViewer();
    const ids: string[] = [];
    (window as unknown as Record<string, unknown>).SwipedeckMedia = { saveMedia: (id: string) => ids.push(id), shareMedia: (id: string) => ids.push(id) };
    i18n.setLocale("ja", { persist: false });
    const answer = async (id: string, status: string, detail: string) => {
      copyToast.hidden = true;
      copyToast.textContent = "";
      (window as unknown as { __swipedeckMediaCallback: (...a: string[]) => void }).__swipedeckMediaCallback(id, status, detail);
      await flushMicrotasks();
      return copyToast.hidden ? "" : copyToast.textContent;
    };
    const first = makeCard([png("a"), png("b")]);
    const leave: Record<string, () => void> = {
      "closed": () => ctrl.close(),
      "another file": () => ctrl.go(1),
      "another card": () => { ctrl.close(); ctrl.open(makeCard([png("c")]), 0); },
      "same file again": () => { ctrl.close(); ctrl.open(first, 0); },
    };
    for (const [where, go] of Object.entries(leave)) {
      for (const [status, detail, text] of [["saved", "a.png", "保存しました（a.png）"], ["error", "no-space", "保存できませんでした（空き容量が足りません）"]] as const) {
        ids.length = 0;
        ctrl.open(first, 0);
        await press(downloadBtn);
        expect([where, ids.length]).toEqual([where, 1]);
        go();
        if (where === "same file again") {
          expect([downloadBtn.disabled, downloadBtn.getAttribute("aria-busy"), shareBtn.disabled]).toEqual([true, "true", false]);
          await press(downloadBtn);
          await press(shareBtn);
          expect(ids.length).toBe(1);
        } else {
          expect([where, downloadBtn.disabled]).toEqual([where, false]);
        }
        expect([where, await answer(ids[0]!, status, detail)]).toEqual([where, text]);
        expect([where, await answer(ids[0]!, status, detail)]).toEqual([where, ""]);
        expect(downloadBtn.disabled).toBe(false);
      }
    }
    // Cancelling in the picker stays silent after leaving too.
    ids.length = 0;
    ctrl.open(first, 0);
    await press(downloadBtn);
    ctrl.close();
    expect(await answer(ids[0]!, "cancelled", "")).toBe("");
  });

  test("failures are told apart from successes, and the app's newer codes have words of their own", async () => {
    const { ctrl, downloadBtn, copyToast } = makeViewer();
    const ids: string[] = [];
    (window as unknown as Record<string, unknown>).SwipedeckMedia = { saveMedia: (id: string) => ids.push(id), shareMedia() {} };
    ctrl.open(makeCard([png("a")]), 0);
    const answer = async (status: string, detail: string) => {
      await press(downloadBtn);
      (window as unknown as { __swipedeckMediaCallback: (...a: string[]) => void }).__swipedeckMediaCallback(ids.at(-1)!, status, detail);
      await flushMicrotasks();
      return [copyToast.textContent, copyToast.getAttribute("data-tone"), copyToast.getAttribute("role"), copyToast.querySelectorAll(".ct-mark").length];
    };
    i18n.setLocale("ja", { persist: false });
    expect(await answer("error", "restore-failed")).toEqual(["保存に失敗し、上書き先も元に戻せませんでした", "error", "alert", 1]);
    expect(await answer("error", "picker-busy")).toEqual(["開いている保存先の画面を先に終えてください", "error", "alert", 1]);
    expect(await answer("saved", "a.png")).toEqual(["保存しました（a.png）", null, "status", 0]);
    i18n.setLocale("en", { persist: false });
    expect(await answer("error", "restore-failed")).toEqual(["Save failed; the old file was not restored", "error", "alert", 1]);
    expect(await answer("error", "picker-busy")).toEqual(["Finish the open save screen first", "error", "alert", 1]);
    // A long name is cut by CSS in its middle; its end and extension sit in the part that never shrinks.
    await answer("saved", "とても長いファイル名のテスト用の写真その一.jpeg");
    expect(copyToast.querySelectorAll(".ct-cut").map((e) => e.textContent)).toEqual(["とても長いファイル名のテスト用の写"]);
    expect(copyToast.textContent).toBe("Saved (とても長いファイル名のテスト用の写真その一.jpeg)");
  });

  /** A picked file as the browser gives it: `content` changes only when a writer is closed. */
  function pickedFile(opts: { content?: string; lastModified?: number; abort?: boolean; writeFails?: boolean } = {}) {
    const log: string[] = [];
    const file = { content: opts.content ?? "", removed: false, log };
    let draft = "";
    const handle = {
      name: "picked.png",
      getFile: async () => ({ size: file.content.length, lastModified: opts.lastModified ?? Date.now() }),
      remove: async () => { file.removed = true; },
      createWritable: async () => {
        log.push("open");
        return {
          write: async (blob: Blob) => {
            const text = await blob.text();
            if (opts.writeFails) { draft = text.slice(0, 2); throw new Error("disk full"); }
            draft = text;
          },
          close: async () => { log.push("close"); file.content = draft; },
          ...(opts.abort === false ? {} : { abort: async () => { log.push("abort"); } }),
        };
      },
    };
    (window as unknown as Record<string, unknown>).showSaveFilePicker = async () => handle;
    return { file, handle };
  }
  const answerWith = (body: string, headers: Record<string, string>) => {
    globalThis.fetch = (async () => new Response(body, { status: 200, headers })) as unknown as typeof fetch;
  };
  const target = { href: `/api/media/${"a".repeat(32)}?download=1`, filename: "a.png" };

  test("a file that arrived short is never written over the picked one", async () => {
    const failed = { status: "error", reason: "network" } as const;
    const saved = { status: "saved", filename: "picked.png" } as const;
    const cases: [Record<string, string>, typeof failed | typeof saved][] = [
      [{ [DOWNLOAD_LENGTH_HEADER]: "9" }, failed],
      [{ [DOWNLOAD_LENGTH_HEADER]: "5" }, saved],
      // The server's own number decides, whatever a relay did to Content-Length.
      [{ [DOWNLOAD_LENGTH_HEADER]: "9", "Content-Length": "5" }, failed],
      [{ [DOWNLOAD_LENGTH_HEADER]: "5", "Content-Length": "3", "Content-Encoding": "br" }, saved],
      // An older server: Content-Length, unless it counts a compressed body.
      [{ "Content-Length": "9" }, failed],
      [{ "Content-Length": "9", "Content-Encoding": "gzip" }, saved],
      [{}, saved],
      [{ [DOWNLOAD_LENGTH_HEADER]: "unknown" }, saved],
    ];
    for (const [headers, expected] of cases) {
      const { file } = pickedFile({ content: "THE OLD FILE" });
      answerWith("SHORT", headers);
      expect([headers, await mediaActions.saveMediaAsset(target)]).toEqual([headers, expected]);
      expect([headers, file.content, file.removed]).toEqual([headers, expected === saved ? "SHORT" : "THE OLD FILE", false]);
      if (expected === failed) expect(file.log).toEqual([]);
    }
    // The other ways out do not hand on a short file either.
    delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
    answerWith("SHORT", { [DOWNLOAD_LENGTH_HEADER]: "9" });
    expect(await mediaActions.saveMediaAsset(target)).toEqual(failed);
    let sheets = 0;
    const nav = navigator as unknown as Record<string, unknown>;
    nav.canShare = () => true;
    nav.share = async () => { sheets++; };
    expect(await mediaActions.shareMediaAsset(png("a"), target)).toEqual(failed);
    expect(sheets).toBe(0);
  });

  test("only a 200 is the whole file: any other answer is saved, shared, copied and downloaded nowhere", async () => {
    const failed = { status: "error", reason: "network" };
    const nav = navigator as unknown as Record<string, unknown>;
    const g = globalThis as Record<string, unknown>;
    const createObjectURL = URL.createObjectURL;
    let handedOver: string[] = [];
    URL.createObjectURL = () => { handedOver.push("download"); return "blob:x"; };
    g.ClipboardItem = class { constructor(readonly data: Record<string, Promise<Blob>>) {} };
    nav.clipboard = {
      write: async ([item]: { data: Record<string, Promise<Blob>> }[]) => { await item!.data["image/png"]; handedOver.push("copy"); },
    };
    const share = () => mediaActions.shareMediaAsset(png("a"), target);
    const ways: Record<string, () => Promise<unknown>> = {
      "picked file": async () => {
        const { file } = pickedFile({ content: "THE OLD FILE" });
        const result = await mediaActions.saveMediaAsset(target);
        handedOver.push(...file.log);
        if (file.removed) handedOver.push("removed");
        return result;
      },
      "download": () => {
        delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
        return mediaActions.saveMediaAsset(target);
      },
      "copy": share,
      "share sheet": () => {
        nav.canShare = () => true;
        nav.share = async () => { handedOver.push("sheet"); };
        return share();
      },
    };
    const wrong: unknown[] = [];
    try {
      for (const [way, run] of Object.entries(ways)) {
        for (const status of [200, 206, 203, 204]) {
          handedOver = [];
          // Its own Content-Length fits: the status alone tells that this is a part.
          globalThis.fetch = (async () => new Response(status === 204 ? null : new Blob(["PART"], { type: "image/png" }), {
            status,
            headers: status === 206 ? { "Content-Length": "4", "Content-Range": "bytes 0-3/4000" } : {},
          })) as unknown as typeof fetch;
          const result = await run();
          const refused = Bun.deepEquals(result, failed) && handedOver.length === 0;
          if (refused !== (status !== 200)) wrong.push([way, status, result, handedOver]);
        }
      }
    } finally {
      URL.createObjectURL = createObjectURL;
    }
    expect(wrong).toEqual([]);
  });

  test("the name on screen is the one saved and shared: the server's is only for a file without a name", async () => {
    // The server keeps one copy of the same content, under the name it came with first.
    const answer = { "Content-Type": "image/png", "Content-Disposition": contentDispositionAttachment("別のカードの写真.png", "image/png") };
    const cases: Array<[screen: string, mime: string | undefined, headers: Record<string, string>, given: string]> = [
      ["photo.jpg", "image/jpeg", answer, "photo.jpg"],
      ["現場の写真.png", "image/png", answer, "現場の写真.png"],
      ["../秘密/写真\u202e.png", "image/png", answer, "写真.png"],
      ["現場の写真", "image/png", answer, "現場の写真.png"],
      ["現場の写真", undefined, answer, "現場の写真.png"],
      ["", "image/png", answer, "別のカードの写真.png"],
      [" \u3000", "image/png", answer, "別のカードの写真.png"],
      ["", "image/png", { "Content-Type": "image/png" }, "attachment.png"],
    ];
    const nav = navigator as unknown as Record<string, unknown>;
    nav.canShare = () => true;
    let shared: { files: File[]; title: string } | undefined;
    nav.share = async (data: typeof shared) => { shared = data; };
    const append = document.body.appendChild;
    let link: { download?: string } | undefined;
    document.body.appendChild = ((el: Node) => {
      if ((el as HTMLElement).tagName?.toLowerCase() === "a") link = el as unknown as typeof link;
      return append.call(document.body, el);
    }) as typeof append;
    const createObjectURL = URL.createObjectURL;
    URL.createObjectURL = () => "blob:x";
    i18n.setLocale("ja", { persist: false });
    try {
      for (const [screen, mime, headers, given] of cases) {
        globalThis.fetch = (async () => new Response(TINY_PNG, { status: 200, headers })) as unknown as typeof fetch;
        const { ctrl, downloadBtn, shareBtn, copyToast } = makeViewer();
        ctrl.open(makeCard([{ id: "1", kind: "image", name: screen, aspect: 1, mime, url: `/api/media/${idOf("a")}` }]), 0);
        await press(downloadBtn);
        await settle();
        expect([screen, link?.download, copyToast.textContent]).toEqual([screen, given, `ダウンロードフォルダへ保存しました（${given}）`]);
        await press(shareBtn);
        await settle();
        expect([screen, shared?.files[0]?.name, shared?.title]).toEqual([screen, given, given]);
        ctrl.close();
      }
    } finally {
      document.body.appendChild = append;
      URL.createObjectURL = createObjectURL;
    }
  });

  test("every shape of a name: saved, shared and handed to the app under the same one, and told so", async () => {
    const nav = navigator as unknown as Record<string, unknown>;
    const w = window as unknown as Record<string, unknown>;
    const got: string[][] = [], due: string[][] = [];
    const append = document.body.appendChild;
    const createObjectURL = URL.createObjectURL;
    let name = "";
    document.body.appendChild = ((el: Node) => {
      if ((el as HTMLElement).tagName?.toLowerCase() === "a") name = (el as HTMLAnchorElement).download;
      return append.call(document.body, el);
    }) as typeof append;
    URL.createObjectURL = () => "blob:x";
    nav.canShare = () => true;
    nav.share = async (data: { files: File[] }) => { name = data.files[0]!.name; };
    i18n.setLocale("ja", { persist: false });
    try {
      for (const [screen, mime, given] of NAMES) {
        const type = mime!;
        globalThis.fetch = (async () => new Response(TINY_PNG, { status: 200, headers: { "Content-Type": type } })) as unknown as typeof fetch;
        const { ctrl, downloadBtn, shareBtn, copyToast } = makeViewer();
        const names = [screen];
        const run = async (btn: MiniElement) => {
          name = "";
          await press(btn);
          await settle();
          names.push(name);
        };
        ctrl.open(makeCard([{ id: "1", kind: "image", name: screen, aspect: 1, mime: type, url: `/api/media/${idOf("a")}` }]), 0);
        await run(downloadBtn);
        names.push(copyToast.textContent!);
        await run(shareBtn);
        w.showSaveFilePicker = async (opts: { suggestedName: string }) => {
          name = opts.suggestedName;
          throw new DOMException("", "AbortError");
        };
        await run(downloadBtn);
        // The app uses the name as it is, once it has an extension.
        const ask = (id: string, _url: string, suggested: string) => {
          name = suggested;
          queueMicrotask(() => (w.__swipedeckMediaCallback as (id: string, status: string) => void)(id, "cancelled"));
        };
        w.SwipedeckMedia = { saveMedia: ask, shareMedia: ask };
        await run(downloadBtn);
        await run(shareBtn);
        delete w.SwipedeckMedia;
        delete w.showSaveFilePicker;
        ctrl.close();
        got.push(names);
        due.push([screen, given, `ダウンロードフォルダへ保存しました（${given}）`, given, given, given, given]);
      }
    } finally {
      document.body.appendChild = append;
      URL.createObjectURL = createObjectURL;
    }
    expect(got).toEqual(due);
  });

  test("a failed write never commits its half: abort() where there is one, and no close() where there is none", async () => {
    for (const abort of [true, false]) {
      const { file } = pickedFile({ content: "THE OLD FILE", abort, writeFails: true });
      answerWith("NEW DATA", { [DOWNLOAD_LENGTH_HEADER]: "8" });
      expect(await mediaActions.saveMediaAsset(target)).toEqual({ status: "error", reason: "destination" });
      expect(file.content).toBe("THE OLD FILE");
      expect(file.log).toEqual(abort ? ["open", "abort"] : ["open"]);
    }
  });

  test("a failed save removes only the new, empty file it left behind", async () => {
    const fail = () => { globalThis.fetch = (async () => new Response("x", { status: 500 })) as unknown as typeof fetch; };
    const removedAfter = async (opts: Parameters<typeof pickedFile>[0]) => {
      const { file } = pickedFile(opts);
      fail();
      expect((await mediaActions.saveMediaAsset(target)).status).toBe("error");
      return file.removed;
    };
    expect(await removedAfter({})).toBe(true);
    expect(await removedAfter({ content: "THE OLD FILE" })).toBe(false);
    expect(await removedAfter({ lastModified: Date.now() - 60_000 })).toBe(false);
    // A write that fails leaves the new file empty as well.
    const { file } = pickedFile({ writeFails: true });
    answerWith("NEW DATA", {});
    expect((await mediaActions.saveMediaAsset(target)).status).toBe("error");
    expect(file.removed).toBe(true);
    // A browser without remove(): the failure is reported as usual.
    const old = pickedFile();
    delete (old.handle as Partial<typeof old.handle>).remove;
    fail();
    expect(await mediaActions.saveMediaAsset(target)).toEqual({ status: "error", reason: "network" });
  });

  test("a browser save: a stalled download gives the button back, one that keeps arriving does not", async () => {
    const { ctrl, downloadBtn } = makeViewer();
    delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
    const realSetTimeout = globalThis.setTimeout;
    let release: (() => void) | undefined;
    let armed = 0;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms !== mediaActions.BUSY_RELEASE_MS) return (realSetTimeout as unknown as (...a: unknown[]) => unknown)(fn, ms, ...rest);
      armed++;
      release = fn;
      return 0;
    }) as unknown as typeof setTimeout;
    try {
      let push!: ReadableStreamDefaultController<Uint8Array>;
      globalThis.fetch = (async () => new Response(new ReadableStream<Uint8Array>({ start: (c) => { push = c; } }), { status: 200 })) as unknown as typeof fetch;
      ctrl.open(makeCard([png("a")]), 0);
      await press(downloadBtn);
      await new Promise((r) => realSetTimeout(r, 5));
      expect([downloadBtn.disabled, armed]).toEqual([true, 1]);
      push.enqueue(new Uint8Array([1]));
      await new Promise((r) => realSetTimeout(r, 5));
      expect([downloadBtn.disabled, armed]).toEqual([true, 2]);
      release!();
      expect(downloadBtn.disabled).toBe(false);
      push.enqueue(new Uint8Array([2]));
      await new Promise((r) => realSetTimeout(r, 5));
      expect(downloadBtn.disabled).toBe(true);
      push.error(new Error("cut"));
      await new Promise((r) => realSetTimeout(r, 5));
      expect(downloadBtn.disabled).toBe(false);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });

  test("a browser share: closing before the sheet opens says so once, closing the sheet stays silent, a failure after that is announced", async () => {
    const { ctrl, shareBtn, copyToast } = makeViewer();
    i18n.setLocale("ja", { persist: false });
    const nav = navigator as unknown as Record<string, unknown>;
    let sheets = 0;
    let failSheet!: (err: Error) => void;
    nav.canShare = () => true;
    nav.share = () => { sheets++; return new Promise((_, reject) => { failSheet = reject; }); };
    let arrive!: () => void;
    globalThis.fetch = (() => new Promise((resolve) => { arrive = () => resolve(new Response(TINY_PNG, { status: 200 })); })) as unknown as typeof fetch;
    const start = async () => {
      copyToast.hidden = true;
      copyToast.textContent = "";
      ctrl.open(makeCard([png("a")]), 0);
      await press(shareBtn);
    };

    for (const [lang, text] of [["ja", "共有できませんでした（画面が先に閉じました）"], ["en", "Share failed (the viewer closed first)"]] as const) {
      i18n.setLocale(lang, { persist: false });
      await start();
      ctrl.close();
      arrive();
      await settle();
      expect([sheets, copyToast.hidden, copyToast.textContent, copyToast.getAttribute("data-tone")]).toEqual([0, false, text, "error"]);
    }
    i18n.setLocale("ja", { persist: false });

    // The user closes the share sheet, with the viewer still open or closed meanwhile.
    for (const leave of [() => {}, () => ctrl.close()]) {
      sheets = 0;
      await start();
      arrive();
      await settle();
      leave();
      failSheet(Object.assign(new Error("dismissed"), { name: "AbortError" }));
      await settle();
      expect([sheets, copyToast.hidden]).toEqual([1, true]);
    }

    sheets = 0;
    await start();
    arrive();
    await settle();
    expect(sheets).toBe(1);
    ctrl.close();
    failSheet(new Error("no app"));
    await settle();
    expect(copyToast.textContent).toBe("共有できませんでした（もう一度お試しください）");
    expect(copyToast.getAttribute("data-tone")).toBe("error");
  });

  test("hides #fsShare when unsupported (no dead empty buttons) and hides both buttons for unsafe URLs", () => {
    const idA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const idB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const { ctrl, shareBtn, downloadBtn } = makeViewer();
    const card = makeCard([
      { id: "1", kind: "video", name: "clip.mp4", aspect: 16 / 9, mime: "video/mp4", url: `/api/media/${idA}` },
      { id: "2", kind: "image", name: "photo.png", aspect: 1, mime: "image/png", url: `/api/media/${idB}` },
      { id: "3", kind: "image", name: "evil", aspect: 1, mime: "image/png", url: "javascript:alert(1)" },
      { id: "4", kind: "image", name: "xss", aspect: 1, mime: "image/svg+xml", url: "data:image/svg+xml,<svg/>" },
      { id: "5", kind: "image", name: "ext", aspect: 1, mime: "image/png", url: "https://evil.example/a.png" },
    ]);

    // No bridge, no navigator.share, no ClipboardItem -> #fsShare hidden on video & image
    ctrl.open(card, 0);
    expect(downloadBtn.hidden).toBe(false);
    expect(shareBtn.hidden).toBe(true);

    // Enable desktop ClipboardItem + clipboard.write -> image shows #fsShare, video STILL hides #fsShare!
    (globalThis as Record<string, unknown>).ClipboardItem = class {
      constructor(public items: Record<string, unknown>) {}
    };
    (navigator as unknown as Record<string, unknown>).clipboard = {
      write: async () => {},
    };
    ctrl.open(card, 0); // video
    expect(shareBtn.hidden).toBe(true);
    ctrl.go(1); // raster image
    expect(shareBtn.hidden).toBe(false);
    expect(shareBtn.getAttribute("data-share-mode")).toBe("clipboard-image");

    // Unsafe URLs -> BOTH buttons hidden
    for (const idx of [2, 3, 4]) {
      ctrl.go(idx);
      expect(downloadBtn.hidden).toBe(true);
      expect(shareBtn.hidden).toBe(true);
    }

    // Text-only card -> BOTH hidden
    ctrl.open(makeCard([]), 0);
    expect(downloadBtn.hidden).toBe(true);
    expect(shareBtn.hidden).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 4. Service Worker pass-through for ?download=1
// ---------------------------------------------------------------------------
describe("Service Worker ?download=1 pass-through", () => {
  test("public/sw.js never intercepts or caches any ?download=1 request", () => {
    const swCode = readFileSync(join(ROOT, "public", "sw.js"), "utf8");
    const listeners = new Map<string, (e: unknown) => void>();
    const fakeSelf = {
      location: { origin: "http://127.0.0.1:4177" },
      addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
      skipWaiting: async () => {},
      clients: { claim: async () => {}, matchAll: async () => [], openWindow: async () => {} },
      registration: { showNotification: async () => {} },
      navigator: { language: "ja-JP" },
    };
    const runner = new Function("self", swCode);
    runner(fakeSelf);

    const onFetch = listeners.get("fetch");
    expect(typeof onFetch).toBe("function");

    const downloadUrls = [
      "http://127.0.0.1:4177/api/media/0123456789abcdef0123456789abcdef?download=1",
      "http://127.0.0.1:4177/api/history-media/0123456789abcdef0123456789abcdef?download=1",
      "http://127.0.0.1:4177/api/agent/attachment/0123456789abcdef0123456789abcdef?download=1",
      "http://127.0.0.1:4177/api/comment/attachment/0123456789abcdef0123456789abcdef?download=1",
      "http://127.0.0.1:4177/api/sandbox-media/demo-screen-specimen?download=1",
      "http://127.0.0.1:4177/sandbox/demo-preview.mp4?download=1",
      "http://127.0.0.1:4177/styles.css?download=1",
    ];
    for (const u of downloadUrls) {
      let intercepted = false;
      onFetch!({
        request: new Request(u, { method: "GET" }),
        respondWith: () => {
          intercepted = true;
        },
      });
      expect(intercepted).toBe(false);
    }
  });
});
