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
  isDownloadRequested,
  mimeToExtension,
  resolveDownloadTarget,
  safeDownloadFilename,
} from "../../src/shared/media-download";
import type { Card, MediaAsset } from "../../src/shared/types";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy, MediaRegistry, SESSION_COOKIE_NAME } from "../../src/server/security";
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
// 3. FullscreenController client behavior (#fsDownload)
// ---------------------------------------------------------------------------
describe("FullscreenController download button", () => {
  let dom: InstalledDom;
  let fsMod: typeof import("../../src/client/fullscreen");
  let i18n: typeof import("../../src/client/i18n");

  beforeAll(async () => {
    dom = installMiniDom({ language: "ja-JP" });
    const g = globalThis as Record<string, unknown>;
    g.innerWidth = 1440;
    g.innerHeight = 900;
    g.addEventListener = () => {};
    g.removeEventListener = () => {};
    g.setTimeout = setTimeout;
    g.clearTimeout = clearTimeout;
    fsMod = await import("../../src/client/fullscreen");
    i18n = await import("../../src/client/i18n");
  });

  afterAll(() => dom.restore());

  afterEach(() => {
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
    const downloadBtn = mk("a", "fsDownload");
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
    hudTop.append(counter, kindBadge, title, downloadBtn, hudToggleBtn, nativeFsBtn, closeBtn);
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
      downloadBtn: downloadBtn as unknown as HTMLAnchorElement,
    });
    return { ctrl, root, downloadBtn, copyToast };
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

  test("tracks active slide, compare mode, unsafe URL rejection, JA/EN locale switch, toast & stopPropagation", () => {
    const idA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const idB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const { ctrl, root, downloadBtn, copyToast } = makeViewer();

    const card = makeCard([
      { id: "1", kind: "image", name: "画面A.png", aspect: 1, mime: "image/png", url: `/api/media/${idA}` },
      { id: "2", kind: "svg", name: "図表B", aspect: 16 / 9, mime: "image/svg+xml", url: `/api/history-media/${idB}` },
      { id: "3", kind: "image", name: "evil", aspect: 1, mime: "image/png", url: "javascript:alert(1)" },
      { id: "4", kind: "image", name: "xss", aspect: 1, mime: "image/svg+xml", url: "data:image/svg+xml,<svg/>" },
      { id: "5", kind: "image", name: "ext", aspect: 1, mime: "image/png", url: "https://evil.example/a.png" },
    ]);

    i18n.setLocale("ja", { persist: false });
    ctrl.open(card, 0);
    expect(downloadBtn.hidden).toBe(false);
    expect(downloadBtn.getAttribute("href")).toBe(`/api/media/${idA}?download=1`);
    expect(downloadBtn.getAttribute("download")).toBe("画面A.png");
    expect(downloadBtn.getAttribute("aria-label")).toBe("ファイルを保存");
    expect(downloadBtn.getAttribute("title")).toBe("ファイルを保存");

    // Click shows toast, stops propagation, keeps viewer open
    let rootClicked = false;
    root.addEventListener("click", () => {
      rootClicked = true;
    });
    const clickEv = new MiniEvent("click", { bubbles: true });
    downloadBtn.dispatchEvent(clickEv);
    expect(rootClicked).toBe(false);
    expect(ctrl.isOpen).toBe(true);
    expect(copyToast.hidden).toBe(false);
    expect(copyToast.textContent).toBe("保存を開始しました");

    // Switch to slide 2 -> href & download (with MIME ext completion) update immediately
    ctrl.next();
    expect(downloadBtn.hidden).toBe(false);
    expect(downloadBtn.getAttribute("href")).toBe(`/api/history-media/${idB}?download=1`);
    expect(downloadBtn.getAttribute("download")).toBe("図表B.svg");

    // Switch locale to EN -> labels & toast follow immediately
    i18n.setLocale("en", { persist: false });
    ctrl.refreshLocale();
    expect(downloadBtn.getAttribute("aria-label")).toBe("Save file");
    expect(downloadBtn.getAttribute("title")).toBe("Save file");
    downloadBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    expect(copyToast.textContent).toBe("Download started");

    // Compare mode stays synced to currently selected asset (slide 2 = idB)
    ctrl.toggleCompare();
    expect(ctrl.isCompareMode).toBe(true);
    expect(downloadBtn.hidden).toBe(false);
    expect(downloadBtn.getAttribute("href")).toBe(`/api/history-media/${idB}?download=1`);
    ctrl.toggleCompare();

    // Unsafe URLs -> button hidden and href/download removed
    for (const idx of [2, 3, 4]) {
      ctrl.go(idx);
      expect(downloadBtn.hidden).toBe(true);
      expect(downloadBtn.getAttribute("href")).toBeNull();
      expect(downloadBtn.getAttribute("download")).toBeNull();
    }

    // Text-only card -> hidden
    ctrl.open(makeCard([]), 0);
    expect(downloadBtn.hidden).toBe(true);
    expect(downloadBtn.getAttribute("href")).toBeNull();

    // Close resets button
    ctrl.open(card, 0);
    expect(downloadBtn.hidden).toBe(false);
    ctrl.close();
    expect(downloadBtn.hidden).toBe(true);
    expect(downloadBtn.getAttribute("href")).toBeNull();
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
