import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { encodePng } from "../../scripts/build";
import { ASSET_VERSION } from "../../src/client/build-meta";
import { createApp } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";
import { ChatAttachmentStore, buildWireText, stripWireAttachmentBlock, validateAttachmentUpload } from "../../src/server/chat-attachments";
import type { RawAgentReadResult } from "../../src/server/agent-channels";
import type { RunResult } from "../../src/server/orca-adapter";
import { CHAT_ATTACH_ACCEPT, type AgentThread, type ChatAttachment, type ChatReceipt } from "../../src/shared/agent-chat";

function makePng(): Uint8Array {
  const rgba = new Uint8Array(4 * 4 * 4).fill(200);
  return new Uint8Array(encodePng(4, 4, rgba));
}

function makeJpeg(): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
}

function makeWebp(): Uint8Array {
  // RIFF + size + WEBP + VP8 chunk header
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
    0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
}

function makeSimplePdf(): Uint8Array {
  const stream = "BT /F1 18 Tf 40 760 Td (Chat Attachment PDF Page 1) Tj ET";
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];
  const header = Buffer.from("%PDF-1.4\n", "utf8");
  const parts: Buffer[] = [header];
  const offsets: number[] = [0];
  let offset = header.byteLength;
  for (const o of objects) {
    offsets.push(offset);
    const b = Buffer.from(o, "utf8");
    parts.push(b);
    offset += b.byteLength;
  }
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  parts.push(Buffer.from(xref, "utf8"));
  return new Uint8Array(Buffer.concat(parts));
}

function makeHarness(opts: { dir?: string; demo?: boolean; totalMaxBytes?: number } = {}) {
  const secret = randomUUID() + randomUUID();
  const origin = "http://127.0.0.1";
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const fixture = {
    chats: [{ id: "chat-home-att", title: "Home", home: true, lastActivityAt: Date.now(), lastAsked: "", lastSaid: "" }],
    reads: {} as Record<string, RawAgentReadResult>,
    sentTexts: [] as string[],
  };
  const app = createApp({
    demoMode: !!opts.demo,
    liveEnabled: true,
    demoShareEnabled: false,
    providers: "all",
    publicUrl: null,
    allowedHosts: ["127.0.0.1"],
    lexiconPath: null,
    historyStorePath: opts.dir ? join(opts.dir, "history.json") : null,
    chatAttachmentsDir: opts.dir ? join(opts.dir, "chat-attachments") : undefined,
    chatAttachmentsTotalMaxBytes: opts.totalMaxBytes,
    inboxStorePath: null,
    inboxToken: secret,
    botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
    mediaPolicy: { roots: [], denied: [] },
    runner: async (args) => {
      switch (args.slice(0, 2).join(" ")) {
        case "bot list":
          return ok({ bots: [{ id: "bot-att-1", name: "Studio", paused: false }] });
        case "bot chats":
          return ok({ bot: "Studio", chats: fixture.chats });
        case "bot item":
          return ok({ items: [], counts: {} });
        case "agent read": {
          const id = args[2]!;
          return ok(fixture.reads[id] ?? { orcaSessionId: id, kind: "chat", state: "done", entries: [] });
        }
        case "agent send": {
          const textArg = args.find((a) => a.startsWith("--text=")) ?? "";
          const body = textArg.slice("--text=".length);
          fixture.sentTexts.push(body);
          fixture.chats[0]!.lastAsked = body.replace(/\n+/g, " ");
          fixture.chats[0]!.lastActivityAt = Date.now();
          return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
        }
        default:
          throw new Error("unexpected CLI: " + args.join(" "));
      }
    },
  });

  const upload = async (
    name: string,
    bytes: Uint8Array,
    mime?: string,
    hdrOverrides: Record<string, string | null> = {},
  ) => {
    const form = new FormData();
    const blob = new File([new Uint8Array(bytes)], name, mime ? { type: mime } : undefined);
    form.append("file", blob, name);
    const headers: Record<string, string> = {
      host: "127.0.0.1",
      origin,
      "x-swipedeck-token": app.token,
    };
    for (const [k, v] of Object.entries(hdrOverrides)) {
      if (v === null) delete headers[k];
      else headers[k] = v;
    }
    const res = await app.fetch(new Request(origin + "/api/agent/attachment", { method: "POST", headers, body: form }));
    return { status: res.status, headers: res.headers, data: (await res.json()) as any };
  };

  const getRaw = async (path: string, hdrOverrides: Record<string, string | null> = {}) => {
    const headers: Record<string, string> = { host: "127.0.0.1", origin, "x-swipedeck-token": app.token };
    for (const [k, v] of Object.entries(hdrOverrides)) {
      if (v === null) delete headers[k];
      else headers[k] = v;
    }
    return app.fetch(new Request(origin + path, { method: "GET", headers }));
  };

  const postJson = async (path: string, body: unknown, auth: "browser" | "agent" = "browser") => {
    const headers: Record<string, string> = {
      host: "127.0.0.1",
      origin,
      "content-type": "application/json",
    };
    if (auth === "browser") headers["x-swipedeck-token"] = app.token;
    else headers.authorization = "Bearer " + secret;
    const res = await app.fetch(new Request(origin + path, { method: "POST", headers, body: JSON.stringify(body) }));
    return { status: res.status, data: (await res.json()) as any };
  };

  return { app, fixture, upload, getRaw, postJson };
}

describe("chat attachments: storage, permissions, MIME/magic & security headers", () => {
  test("saves PNG/JPEG/WebP/PDF/TXT/MD/JSON with 0o700 dir, 0o600 files, random IDs, and strict headers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-chat-att-"));
    try {
      const { app, upload, getRaw } = makeHarness({ dir });
      const attDir = join(dir, "chat-attachments");

      const cases: Array<{
        name: string;
        bytes: Uint8Array;
        mime: string;
        expectedKind: ChatAttachment["kind"];
        expectedServeMime: string;
        expectSandbox: boolean;
        expectDownload: boolean;
      }> = [
        { name: "../../evil-name/shot.png", bytes: makePng(), mime: "image/png", expectedKind: "image", expectedServeMime: "image/png", expectSandbox: true, expectDownload: false },
        { name: "photo.jpg", bytes: makeJpeg(), mime: "image/jpeg", expectedKind: "image", expectedServeMime: "image/jpeg", expectSandbox: true, expectDownload: false },
        { name: "banner.webp", bytes: makeWebp(), mime: "image/webp", expectedKind: "image", expectedServeMime: "image/webp", expectSandbox: true, expectDownload: false },
        { name: "spec.pdf", bytes: makeSimplePdf(), mime: "application/pdf", expectedKind: "pdf", expectedServeMime: "application/pdf", expectSandbox: false, expectDownload: false },
        { name: "notes.txt", bytes: new TextEncoder().encode("plain text\nline 2"), mime: "text/plain", expectedKind: "text", expectedServeMime: "text/plain; charset=utf-8", expectSandbox: true, expectDownload: true },
        { name: "readme.md", bytes: new TextEncoder().encode("# Title\n<script>alert(1)</script>"), mime: "text/markdown", expectedKind: "text", expectedServeMime: "text/plain; charset=utf-8", expectSandbox: true, expectDownload: true },
        { name: "config.json", bytes: new TextEncoder().encode('{"ok":true}'), mime: "application/json", expectedKind: "text", expectedServeMime: "text/plain; charset=utf-8", expectSandbox: true, expectDownload: true },
      ];

      expect(statSync(attDir).mode & 0o777).toBe(0o700);

      for (const c of cases) {
        const up = await upload(c.name, c.bytes, c.mime);
        expect(up.status).toBe(201);
        expect(up.data.ok).toBe(true);
        const att = up.data.attachment as ChatAttachment;
        expect(att.id).toMatch(/^[0-9a-f]{32}$/);
        expect(att.kind).toBe(c.expectedKind);
        expect(att.url).toBe(`/api/agent/attachment/${att.id}`);
        expect(JSON.stringify(att)).not.toContain(dir);
        expect(att.name).not.toContain("..");
        expect(att.name).not.toContain("/");

        const ext = c.name.slice(c.name.lastIndexOf(".")).toLowerCase();
        const diskFile = join(attDir, `${att.id}${ext}`);
        expect(existsSync(diskFile)).toBe(true);
        expect(statSync(diskFile).mode & 0o777).toBe(0o600);

        const served = await getRaw(att.url!);
        expect(served.status).toBe(200);
        expect(served.headers.get("x-content-type-options")).toBe("nosniff");
        expect(served.headers.get("content-type")).toBe(c.expectedServeMime);
        const csp = served.headers.get("content-security-policy") ?? "";
        if (c.expectSandbox) expect(csp).toContain("sandbox");
        else expect(csp).toBe("default-src 'none'; object-src 'self'; frame-ancestors 'none'");
        const disp = served.headers.get("content-disposition") ?? "";
        if (c.expectDownload) expect(disp.startsWith("attachment;")).toBe(true);
        else expect(disp).toBe("inline");

        if (c.expectedKind === "pdf") {
          const infoRes = await getRaw(`${att.url}/pdf`);
          expect(infoRes.status).toBe(200);
          const info = (await infoRes.json()) as { ok: boolean; pages: number; renderer: string };
          expect(info.ok).toBe(true);
          if (info.renderer === "poppler" || info.renderer === "gs") {
            expect(info.pages).toBe(1);
            const pageRes = await getRaw(`${att.url}/pdf/page/1?thumb=1`);
            expect(pageRes.status).toBe(200);
            expect(pageRes.headers.get("content-type")).toBe("image/png");
            expect(pageRes.headers.get("x-content-type-options")).toBe("nosniff");
            expect(pageRes.headers.get("content-security-policy")).toContain("sandbox");
          }
        }
      }

      // User filenames never appear on disk (only <32-hex><ext> and index.json).
      const onDisk = readdirSync(attDir);
      expect(onDisk.every((f) => f === "index.json" || /^[0-9a-f]{32}\.(png|jpg|webp|pdf|txt|md|json)$/.test(f))).toBe(true);
      expect(statSync(join(attDir, "index.json")).mode & 0o777).toBe(0o600);
      app.inbox?.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects SVG, HTML, JS, spoofed extensions, NUL bytes, bad UTF-8, traversal, oversize, bad origin & demo writes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-chat-sec-"));
    try {
      const { app, upload, getRaw, postJson } = makeHarness({ dir });

      // Forbidden types (HTML, JS, shell, executable, generic ZIP) and malicious SVG (XXE)
      expect((await upload("xxe.svg", new TextEncoder().encode('<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg>&xxe;</svg>'), "image/svg+xml")).status).toBe(415);
      expect((await upload("page.html", new TextEncoder().encode("<html><script>alert(1)</script></html>"), "text/html")).status).toBe(415);
      expect((await upload("app.js", new TextEncoder().encode("alert(1)"), "text/javascript")).status).toBe(415);
      expect((await upload("run.sh", new TextEncoder().encode("#!/bin/sh\nid"), "application/x-sh")).status).toBe(415);
      expect((await upload("archive.zip", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]), "application/zip")).status).toBe(415);

      // Spoofed extensions (HTML & SVG masquerading as PNG / JPEG / WebP / PDF)
      const htmlBytes = new TextEncoder().encode("<html><body>spoof</body></html>");
      const svgBytes = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>");
      expect((await upload("fake.png", htmlBytes, "image/png")).status).toBe(415);
      expect((await upload("fake-svg.png", svgBytes, "image/png")).status).toBe(415);
      expect((await upload("fake.jpg", htmlBytes, "image/jpeg")).status).toBe(415);
      expect((await upload("fake.webp", htmlBytes, "image/webp")).status).toBe(415);
      expect((await upload("fake.pdf", htmlBytes, "application/pdf")).status).toBe(415);
      // Polyglot HTML before %PDF-
      expect((await upload("polyglot.pdf", new TextEncoder().encode("<html>%PDF-1.4\n"), "application/pdf")).status).toBe(415);

      // Direct validator check: valid PNG bytes with forbidden declared MIME are rejected (415)
      expect(() => validateAttachmentUpload({ fileName: "ok.png", declaredMime: "image/svg+xml", bytes: makePng() })).toThrow();
      expect(() => validateAttachmentUpload({ fileName: "ok.png", declaredMime: "text/html", bytes: makePng() })).toThrow();

      // NUL byte & invalid UTF-8 in text files
      expect((await upload("nul.txt", new Uint8Array([0x61, 0x00, 0x62]), "text/plain")).status).toBe(415);
      expect((await upload("badutf8.md", new Uint8Array([0xff, 0xfe, 0x80]), "text/markdown")).status).toBe(415);

      // Empty file
      expect((await upload("empty.txt", new Uint8Array(0), "text/plain")).status).toBe(400);

      // Oversize text (> 2 MiB) & oversize image (> 15 MiB)
      const bigText = new Uint8Array(2 * 1024 * 1024 + 1).fill(0x41);
      expect((await upload("big.txt", bigText, "text/plain")).status).toBe(413);
      const bigPng = new Uint8Array(15 * 1024 * 1024 + 16);
      bigPng.set(makePng(), 0);
      expect((await upload("big.png", bigPng, "image/png")).status).toBe(413);

      // Guard checks: forged origin (403) & missing CSRF token (403)
      expect((await upload("ok.png", makePng(), "image/png", { origin: "https://evil.example" })).status).toBe(403);
      expect((await upload("ok.png", makePng(), "image/png", { "x-swipedeck-token": null })).status).toBe(403);

      // Valid upload then forged Origin on GET + path traversal attempts
      const valid = await upload("real.png", makePng(), "image/png");
      expect(valid.status).toBe(201);
      const validId = valid.data.attachment.id as string;
      expect((await getRaw(`/api/agent/attachment/${validId}`, { origin: "https://evil.example" })).status).toBe(403);
      for (const badId of ["../index.json", "..%2F..%2Fetc%2Fpasswd", "not-hex-id", "A".repeat(32), `${validId}/../index.json`]) {
        expect((await getRaw(`/api/agent/attachment/${badId}`)).status).toBe(404);
      }

      // Symlink swap defense
      const diskPath = join(dir, "chat-attachments", `${validId}.png`);
      const decoy = join(dir, "decoy.txt");
      writeFileSync(decoy, "secret");
      unlinkSync(diskPath);
      symlinkSync(decoy, diskPath);
      expect((await getRaw(`/api/agent/attachment/${validId}`)).status).toBe(404);

      // Exceeding max 6 attachments per message
      const ids: string[] = [];
      for (let i = 0; i < 7; i++) {
        const r = await upload(`f${i}.txt`, new TextEncoder().encode(`item ${i}`), "text/plain");
        ids.push(r.data.attachment.id);
      }
      const thread = (await postJson("/api/agent/thread", { agent: "Studio" })).data as AgentThread;
      const tooMany = await postJson("/api/agent/message", {
        agent: "Studio",
        channel: thread.selected,
        text: "too many",
        requestId: "req-toomany-1",
        confirmSend: true,
        attachmentIds: ids,
      });
      expect(tooMany.status).toBe(400);

      // Demo mode refuses upload and never touches disk
      const demoDir = join(dir, "demo-check");
      const demo = makeHarness({ dir: demoDir, demo: true });
      expect((await demo.upload("ok.png", makePng(), "image/png")).status).toBe(403);
      expect(existsSync(join(demoDir, "chat-attachments"))).toBe(false);
      demo.app.inbox?.dispose();
      app.inbox?.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("chat attachments: expiry cleanup & LRU total quota enforcement", () => {
  test("prunes expired unreferenced/referenced files and evicts oldest under total byte cap", () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-chat-prune-"));
    try {
      let now = 1_000_000;
      const store = new ChatAttachmentStore({
        dir,
        totalMaxBytes: 120,
        maxAgeMs: 30 * 24 * 3600_000,
        unreferencedMaxAgeMs: 24 * 3600_000,
        now: () => now,
      });

      const a = store.save({ fileName: "a.txt", declaredMime: "text/plain", bytes: new Uint8Array(50).fill(0x61) });
      store.markReferenced([a.id]);
      now += 1000;
      const b = store.save({ fileName: "b.txt", declaredMime: "text/plain", bytes: new Uint8Array(50).fill(0x62) });
      expect(store.count).toBe(2);

      // Adding c (50 bytes) exceeds 120 cap -> unreferenced b is evicted first before referenced a!
      now += 1000;
      const c = store.save({ fileName: "c.txt", declaredMime: "text/plain", bytes: new Uint8Array(50).fill(0x63) });
      expect(store.resolve(b.id)).toBeNull();
      expect(existsSync(join(dir, `${b.id}.txt`))).toBe(false);
      expect(store.resolve(a.id)).not.toBeNull();
      expect(store.resolve(c.id)).not.toBeNull();

      // Advance > 24h: unreferenced c expires, referenced a survives
      now += 25 * 3600_000;
      store.prune();
      expect(store.resolve(c.id)).toBeNull();
      expect(store.resolve(a.id)).not.toBeNull();

      // Advance > 30 days: referenced a expires too
      now += 31 * 24 * 3600_000;
      store.prune();
      expect(store.resolve(a.id)).toBeNull();
      expect(store.count).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("chat attachments: wireText, OrcaChats.sync() strict matching, zero path leaks & idempotency", () => {
  test("syncs replies for text+attachment and attachment-only sends without leaking wireText or local paths", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-chat-wire-"));
    try {
      const { app, fixture, upload, postJson } = makeHarness({ dir });
      const initial = (await postJson("/api/agent/thread", { agent: "Studio" })).data as AgentThread;
      const channel = initial.selected!;

      const img = (await upload("ui-check.png", makePng(), "image/png")).data.attachment as ChatAttachment;
      const pdf = (await upload("spec.pdf", makeSimplePdf(), "application/pdf")).data.attachment as ChatAttachment;
      const md = (await upload("notes.md", new TextEncoder().encode("# Memo\ncheck spacing"), "text/markdown")).data.attachment as ChatAttachment;

      // 1. Text + attachments send (with idempotent retry & conflict check)
      const send1 = await postJson("/api/agent/message", {
        agent: "Studio",
        channel,
        text: "この3点を確認して",
        requestId: "req-att-001",
        confirmSend: true,
        attachmentIds: [img.id, pdf.id, md.id],
      });
      expect(send1.status).toBe(200);
      const r1 = send1.data as ChatReceipt;
      expect(r1.message.text).toBe("この3点を確認して");
      expect(r1.message.attachments?.map((a) => a.id)).toEqual([img.id, pdf.id, md.id]);
      expect(JSON.stringify(r1)).not.toContain(dir);
      expect(JSON.stringify(r1)).not.toContain("wireText");
      expect(JSON.stringify(r1)).not.toContain("[添付ファイル]");

      // Idempotent replay with same requestId -> 200, no duplicate Orca send
      const replay = await postJson("/api/agent/message", {
        agent: "Studio",
        channel,
        text: "この3点を確認して",
        requestId: "req-att-001",
        confirmSend: true,
        attachmentIds: [img.id, pdf.id, md.id],
      });
      expect(replay.status).toBe(200);
      expect(fixture.sentTexts).toHaveLength(1);

      // Same requestId with different attachmentIds -> 409 conflict
      const conflict = await postJson("/api/agent/message", {
        agent: "Studio",
        channel,
        text: "この3点を確認して",
        requestId: "req-att-001",
        confirmSend: true,
        attachmentIds: [img.id],
      });
      expect(conflict.status).toBe(409);

      // Verify wireText sent to Orca contains absolute paths inside chat-attachments/
      const wire1 = fixture.sentTexts[0]!;
      expect(wire1).toContain("この3点を確認して\n\n[添付ファイル]\n");
      expect(wire1).toContain(join(dir, "chat-attachments", `${img.id}.png`));
      expect(wire1).toContain(join(dir, "chat-attachments", `${pdf.id}.pdf`));
      expect(wire1).toContain(join(dir, "chat-attachments", `${md.id}.md`));

      // Sync Turn 1 reply first
      fixture.reads["chat-home-att"] = {
        orcaSessionId: "chat-home-att",
        kind: "chat",
        state: "done",
        entries: [
          { kind: "message", role: "user", text: wire1 },
          { kind: "message", role: "assistant", text: "3点すべて確認しました。" },
        ],
      };
      const synced1 = (await postJson("/api/agent/thread", { agent: "Studio", channel })).data as AgentThread;
      expect(synced1.messages.map((m) => [m.role, m.text, m.status, m.attachments?.length ?? 0])).toEqual([
        ["owner", "この3点を確認して", "received", 3],
        ["agent", "3点すべて確認しました。", "received", 0],
      ]);

      // 2. Attachments-only send (empty text "")
      await Bun.sleep(5);
      const send2 = await postJson("/api/agent/message", {
        agent: "Studio",
        channel,
        text: "",
        requestId: "req-att-002",
        confirmSend: true,
        attachmentIds: [img.id],
      });
      expect(send2.status).toBe(200);
      const r2 = send2.data as ChatReceipt;
      expect(r2.message.text).toBe("");
      expect(r2.message.attachments).toHaveLength(1);
      const wire2 = fixture.sentTexts[1]!;
      expect(wire2.startsWith("[添付ファイル]\n- ui-check.png")).toBe(true);

      // Simulate Orca journal completing Turn 2 using wireText verbatim
      fixture.reads["chat-home-att"] = {
        orcaSessionId: "chat-home-att",
        kind: "chat",
        state: "done",
        entries: [
          ...fixture.reads["chat-home-att"].entries!,
          { kind: "message", role: "user", text: wire2 },
          { kind: "message", role: "assistant", text: "画像のみ受領しました。" },
        ],
      };

      const synced = (await postJson("/api/agent/thread", { agent: "Studio", channel })).data as AgentThread;
      expect(synced.messages.map((m) => [m.role, m.text, m.status, m.attachments?.length ?? 0])).toEqual([
        ["owner", "この3点を確認して", "received", 3],
        ["agent", "3点すべて確認しました。", "received", 0],
        ["owner", "", "received", 1],
        ["agent", "画像のみ受領しました。", "received", 0],
      ]);

      // Zero leakage of raw paths or wireText anywhere in thread response (including recent!)
      const serialized = JSON.stringify(synced);
      expect(serialized).not.toContain(dir);
      expect(serialized).not.toContain("wireText");
      expect(serialized).not.toContain("[添付ファイル]");
      expect(stripWireAttachmentBlock("こんにちは [添付ファイル] - a.png: /Users/secret/a.png")).toBe("こんにちは");
      expect(buildWireText("テスト", [])).toBe("テスト");

      // Reload persistence: new app instance on same dir restores bubbles & attachments
      app.inbox?.dispose();
      const reloaded = makeHarness({ dir });
      const afterReload = (await reloaded.postJson("/api/agent/thread", { agent: "Studio", channel })).data as AgentThread;
      expect(afterReload.messages).toHaveLength(4);
      expect(afterReload.messages[0]!.attachments).toHaveLength(3);
      expect(afterReload.messages[2]!.text).toBe("");
      expect(afterReload.messages[2]!.attachments).toHaveLength(1);
      expect((await reloaded.getRaw(`/api/agent/attachment/${img.id}`)).status).toBe(200);

      // Inbox channel accepts attachments safely without leaking paths
      const poll1 = await reloaded.postJson("/api/inbox/chat", {
        agent: "DeskBot",
        session: "レビュー",
        action: "poll",
        channelId: "desk-att-channel-1",
      }, "agent");
      expect(poll1.status).toBe(200);
      const deskThread = (await reloaded.postJson("/api/agent/thread", { agent: "DeskBot" })).data as AgentThread;
      const deskSend = await reloaded.postJson("/api/agent/message", {
        agent: "DeskBot",
        channel: deskThread.selected,
        text: "確認お願い",
        requestId: "req-inbox-att-1",
        confirmSend: true,
        attachmentIds: [md.id],
      });
      expect(deskSend.status).toBe(200);
      expect(deskSend.data.message.status).toBe("queued");
      const poll2 = await reloaded.postJson("/api/inbox/chat", {
        agent: "DeskBot",
        session: "レビュー",
        action: "poll",
        channelId: "desk-att-channel-1",
      }, "agent");
      expect(poll2.data.messages).toHaveLength(1);
      expect(poll2.data.messages[0].attachments).toHaveLength(1);
      expect(poll2.data.messages[0].attachments[0].id).toBe(md.id);
      expect(JSON.stringify(poll2.data)).not.toContain(dir);
      reloaded.app.inbox?.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("chat attachments: native file input markup & Service Worker cache contract", () => {
  test("built index.html uses a visible native <label> + full-bleed <input type=file> (no hidden/display:none) with Android-safe accept", () => {
    const root = resolve(import.meta.dir, "../..");
    const html = readFileSync(join(root, "public/index.html"), "utf8");
    const match = /<label id="agentAttach"[^>]*>([\s\S]*?)<\/label>/.exec(html);
    expect(match).not.toBeNull();
    const inner = match![1]!;
    expect(inner).toContain('id="agentAttachInput"');
    expect(inner).toContain('type="file"');
    expect(inner).toContain("multiple");
    expect(inner).toContain(`accept="${CHAT_ATTACH_ACCEPT}"`);
    expect(inner).not.toMatch(/\bhidden\b/);
  });

  test("built sw.js versions cache by ASSET_VERSION, skips waiting, claims clients, and serves app shell network-first", () => {
    const root = resolve(import.meta.dir, "../..");
    const sw = readFileSync(join(root, "public/sw.js"), "utf8");
    expect(sw).toContain(`const CACHE = "swipedeck-${ASSET_VERSION}"`);
    expect(sw).toContain("self.skipWaiting()");
    expect(sw).toContain("self.clients.claim()");
    expect(sw).toContain("caches.delete(key)");
    expect(sw).toContain('"/dist/app.js"');
    expect(sw).toContain("networkFirst(req");
  });
});
