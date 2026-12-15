import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodePng } from "../../scripts/build";
import { createApp } from "../../src/server";
import type { RawAgentReadResult } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import {
  BotReplyAttachmentRegistry,
  checkBotReplyAttachmentPath,
  extractBotReplyAttachments,
  parseLocalFileTarget,
  stripLocalMediaPreviewNoise,
} from "../../src/server/bot-reply-attachments";
import type { RunResult } from "../../src/server/orca-adapter";
import { buildMediaPolicy } from "../../src/server/security";
import {
  CHAT_ATTACH_MAX_COUNT,
  CHAT_ATTACH_TEXT_MAX_BYTES,
  type AgentThread,
  type ChatAttachment,
} from "../../src/shared/agent-chat";

function makePng(r = 40, g = 100, b = 180): Uint8Array {
  const rgba = new Uint8Array(8 * 8 * 4);
  for (let i = 0; i < 64; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return new Uint8Array(encodePng(8, 8, rgba));
}

function makeJpeg(): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
}

function makeWebp(): Uint8Array {
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
    0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
}

function makeSimplePdf(): Uint8Array {
  const stream = "BT /F1 16 Tf 40 760 Td (Bot Reply PDF Specimen) Tj ET";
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

function makeHarness(opts: { roots: string[]; maxEntries?: number; demoMode?: boolean }) {
  const secret = randomUUID() + randomUUID();
  const origin = "http://127.0.0.1";
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const fixture = {
    chats: [{ id: "chat-bot-reply-1", title: "Home", home: true, lastActivityAt: Date.now(), lastAsked: "", lastSaid: "" }],
    reads: {} as Record<string, RawAgentReadResult>,
    sentTexts: [] as string[],
  };
  const app = createApp({
    demoMode: !!opts.demoMode,
    liveEnabled: !opts.demoMode,
    demoShareEnabled: false,
    providers: "all",
    publicUrl: null,
    allowedHosts: ["127.0.0.1"],
    lexiconPath: null,
    historyStorePath: null,
    inboxStorePath: null,
    inboxToken: secret,
    botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
    mediaPolicy: buildMediaPolicy({ roots: opts.roots }),
    botReplyAttachmentsMaxEntries: opts.maxEntries,
    runner: async (args) => {
      switch (args.slice(0, 2).join(" ")) {
        case "bot list":
          return ok({ bots: [{ id: "bot-reply-1", name: "Forge", paused: false }] });
        case "bot chats":
          return ok({ bot: "Forge", chats: fixture.chats });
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

  const getRaw = async (path: string, hdrs: Record<string, string> = {}) => {
    const headers: Record<string, string> = { host: "127.0.0.1", origin, ...hdrs };
    return app.fetch(new Request(origin + path, { method: "GET", headers }));
  };

  const uploadInbox = async (name: string, bytes: Uint8Array, mime: string) => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array(bytes)], name, { type: mime }), name);
    const res = await app.fetch(
      new Request(origin + "/api/inbox/attachment", {
        method: "POST",
        headers: { host: "127.0.0.1", origin, authorization: "Bearer " + secret },
        body: form,
      }),
    );
    return { status: res.status, data: (await res.json()) as any };
  };

  return { app, fixture, postJson, getRaw, uploadInbox, secret };
}

describe("bot reply attachments: extraction, URL decoding, and clean text rewriting", () => {
  test("extracts Markdown images, file:// links, URL-encoded paths, and @\"...\" while preserving https links & cleaning text", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "sd-br-extract-")));
    try {
      const ws = join(base, "workspace");
      mkdirSync(join(ws, "my shots"), { recursive: true });
      const png1 = join(ws, "my shots", "mobile view.png");
      const jpg1 = join(ws, "photo.jpg");
      const webp1 = join(ws, "banner.webp");
      const pdf1 = join(ws, "design spec.pdf");
      const md1 = join(ws, "notes.md");
      const json1 = join(ws, "metrics.json");
      writeFileSync(png1, makePng());
      writeFileSync(jpg1, makeJpeg());
      writeFileSync(webp1, makeWebp());
      writeFileSync(pdf1, makeSimplePdf());
      writeFileSync(md1, "# Review\nAll checks passed.\n", "utf8");
      writeFileSync(json1, '{"score":100}\n', "utf8");

      const policy = buildMediaPolicy({ roots: [ws] });
      const registry = new BotReplyAttachmentRegistry(policy);

      const raw = [
        "確認用の資料をまとめました。",
        "",
        `![モバイル案](${ws}/my%20shots/mobile%20view.png)`,
        `- ![バナー](file://${encodeURI(webp1)})`,
        `- [設計書PDF](file://${encodeURI(pdf1)} "v2")`,
        `- [${md1}](file://${md1}#L1-L10)`,
        `- @"${jpg1}"`,
        `- [指標](<${json1}>)`,
        "",
        "参考リンク: [Docs](https://example.com/guide) と ![badge](https://example.com/badge.png)",
        "",
        "```md",
        `![ignored-in-code](${png1})`,
        "```",
      ].join("\n");

      const out = extractBotReplyAttachments(raw, registry);
      expect(out.hadReplacements).toBe(true);
      expect(out.attachments).toHaveLength(6);
      expect(out.attachments.map((a) => a.name)).toEqual([
        "mobile view.png",
        "banner.webp",
        "design spec.pdf",
        "notes.md",
        "photo.jpg",
        "metrics.json",
      ]);
      expect(out.attachments.map((a) => a.kind)).toEqual(["image", "image", "pdf", "text", "image", "text"]);
      // Every URL is an opaque ID (zero filesystem path leakage).
      for (const att of out.attachments) {
        expect(att.id).toMatch(/^[0-9a-f]{32}$/);
        expect(att.url).toBe(`/api/agent/attachment/${att.id}`);
        expect(JSON.stringify(att)).not.toContain(ws);
        expect(JSON.stringify(att)).not.toContain("file://");
      }
      // Display text keeps prose + external HTTPS links + fenced code block, and removes all converted local paths.
      expect(out.text).toContain("確認用の資料をまとめました。");
      expect(out.text).toContain("[Docs](https://example.com/guide)");
      expect(out.text).toContain("![badge](https://example.com/badge.png)");
      expect(out.text).toContain("```md");
      const outsideCode = out.text.split("```md")[0]!;
      expect(outsideCode).not.toContain(ws);
      expect(outsideCode).not.toContain("file://");
      expect(outsideCode).not.toContain("\n\n\n");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("attachment-only Bot reply cleans to empty string without leaving raw paths or stray list markers", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "sd-br-only-")));
    try {
      const png = join(base, "only.png");
      const pdf = join(base, "only.pdf");
      writeFileSync(png, makePng());
      writeFileSync(pdf, makeSimplePdf());
      const registry = new BotReplyAttachmentRegistry(buildMediaPolicy({ roots: [base] }));

      const raw = `- ![preview](${png})\n- [spec](file://${pdf})\n![dup](file://${png})`;
      const out = extractBotReplyAttachments(raw, registry);
      expect(out.hadReplacements).toBe(true);
      expect(out.text).toBe("");
      expect(out.attachments).toHaveLength(2);
      expect(out.attachments.map((a) => a.name)).toEqual(["only.png", "only.pdf"]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("parseLocalFileTarget rejects external URLs, remote file:// hosts, and malformed percent-encoding", () => {
    expect(parseLocalFileTarget("https://example.com/a.png")).toBeNull();
    expect(parseLocalFileTarget("http://127.0.0.1/a.png")).toBeNull();
    expect(parseLocalFileTarget("data:image/png;base64,AAAA")).toBeNull();
    expect(parseLocalFileTarget("javascript:alert(1)")).toBeNull();
    expect(parseLocalFileTarget("//cdn.example.com/a.png")).toBeNull();
    expect(parseLocalFileTarget("file://evil.host/etc/passwd")).toBeNull();
    expect(parseLocalFileTarget("/tmp/%E0%A4%A.png")).toBeNull();
    expect(parseLocalFileTarget("file:///tmp/my%20file.png")).toBe("/tmp/my file.png");
    expect(parseLocalFileTarget("file://localhost/tmp/a.pdf")).toBe("/tmp/a.pdf");
    expect(parseLocalFileTarget("</tmp/with spaces (1).png>")).toBe("/tmp/with spaces (1).png");
  });

  test("stripLocalMediaPreviewNoise removes local paths while keeping https URLs", () => {
    const cleaned = stripLocalMediaPreviewNoise(
      "確認してください ![a](/Users/demo/shot.png) [b](file:///Users/demo/spec.pdf) https://example.com",
    );
    expect(cleaned).not.toContain("/Users/demo");
    expect(cleaned).not.toContain("file://");
    expect(cleaned).toContain("確認してください");
    expect(cleaned).toContain("https://example.com");
  });
});

describe("bot reply attachments: strict security boundary & attack resistance", () => {
  test("blocks path traversal, outside root, root '/' wildcard, symlinks, sensitive dirs/files, and system paths", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "sd-br-sec-")));
    try {
      const ws = join(base, "ws");
      const outside = join(base, "outside");
      const fakeHome = join(ws, "home");
      mkdirSync(ws, { recursive: true });
      mkdirSync(outside, { recursive: true });
      for (const dir of [
        join(fakeHome, ".ssh"),
        join(fakeHome, ".gnupg"),
        join(fakeHome, ".aws"),
        join(fakeHome, ".config"),
        join(fakeHome, ".kube"),
        join(fakeHome, "Library", "Keychains"),
        join(ws, "secrets"),
        join(ws, "credentials"),
        join(ws, ".env.d"),
      ]) {
        mkdirSync(dir, { recursive: true });
      }

      const validPng = join(ws, "ok.png");
      const outsidePng = join(outside, "leak.png");
      writeFileSync(validPng, makePng());
      writeFileSync(outsidePng, makePng());

      // Sensitive files (all with valid PNG or UTF-8 bytes so only path policy blocks them!)
      const sensitivePaths = [
        join(fakeHome, ".ssh", "id_ed25519.txt"),
        join(fakeHome, ".gnupg", "trust.txt"),
        join(fakeHome, ".aws", "config.txt"),
        join(fakeHome, ".config", "settings.json"),
        join(fakeHome, ".kube", "config.txt"),
        join(fakeHome, ".netrc"),
        join(fakeHome, ".npmrc"),
        join(fakeHome, ".git-credentials"),
        join(fakeHome, "Library", "Keychains", "login.txt"),
        join(ws, ".env"),
        join(ws, ".env.local"),
        join(ws, ".env.txt"),
        join(ws, ".env.d", "shot.png"),
        join(ws, "server.pem"),
        join(ws, "server.pem.txt"),
        join(ws, "private.key"),
        join(ws, "private.key.txt"),
        join(ws, "cert.p12"),
        join(ws, "cert.pfx"),
        join(ws, "id_rsa.txt"),
        join(ws, "id_ed25519.txt"),
        join(ws, "credentials.json"),
        join(ws, "secret.json"),
        join(ws, "secrets.json"),
        join(ws, "auth.json"),
        join(ws, "settings.json"),
        join(ws, "mcp.json"),
        join(ws, "bot.json"),
        join(ws, "config.json"),
        join(ws, "inbox.json"),
        join(ws, "token.txt"),
        join(ws, ".git", "config.txt"),
        join(ws, "secrets", "chart.png"),
        join(ws, "credentials", "doc.pdf"),
      ];
      mkdirSync(join(ws, ".git"), { recursive: true });
      for (const p of sensitivePaths) {
        writeFileSync(p, p.endsWith(".png") ? makePng() : p.endsWith(".pdf") ? makeSimplePdf() : "SENSITIVE=1\n");
      }

      // Symlink escape attempts inside ws
      const symOutside = join(ws, "escape.png");
      const symSsh = join(ws, "ssh-leak.txt");
      const symEnv = join(ws, "env-leak.txt");
      symlinkSync(outsidePng, symOutside);
      symlinkSync(join(fakeHome, ".ssh", "id_ed25519.txt"), symSsh);
      symlinkSync(join(ws, ".env.txt"), symEnv);

      const policy = buildMediaPolicy({ home: fakeHome, roots: [ws] });
      const check = (p: string) => checkBotReplyAttachmentPath(p, policy, { home: fakeHome });

      // Valid file passes
      expect(check(validPng).ok).toBe(true);

      // Traversal & malformed paths rejected
      expect(check(join(ws, "..", "outside", "leak.png")).ok).toBe(false);
      expect(check("relative/ok.png").ok).toBe(false);
      expect(check(`${ws}/ok.png\0.png`).ok).toBe(false);
      expect(check(outsidePng).ok).toBe(false);

      // Root '/' wildcard policy must NEVER allow arbitrary files
      const rootWildcardPolicy = { roots: ["/"], denied: [] };
      expect(checkBotReplyAttachmentPath(validPng, rootWildcardPolicy, { home: fakeHome }).ok).toBe(false);

      // Symlink escapes blocked
      expect(check(symOutside).ok).toBe(false);
      expect(check(symSsh).ok).toBe(false);
      expect(check(symEnv).ok).toBe(false);

      // Every sensitive credential / secret / key path blocked
      for (const p of sensitivePaths) {
        expect(check(p).ok).toBe(false);
      }

      // System regions unconditionally blocked (even if misconfigured in roots)
      const permissiveSysPolicy = { roots: ["/etc", "/private/etc", "/System", "/Library", "/var", "/proc"], denied: [] };
      for (const sysPath of ["/etc/passwd", "/private/etc/hosts", "/System/Library/CoreServices/SystemVersion.plist", "/Library/Preferences/com.apple.loginwindow.plist", "/var/log/system.log", "/proc/self/environ"]) {
        expect(checkBotReplyAttachmentPath(sysPath, permissiveSysPolicy, { home: fakeHome }).ok).toBe(false);
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("rejects SVG, HTML, XML, JS, executables, spoofed magic bytes, NUL in text, invalid UTF-8, empty and oversized files", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "sd-br-mime-")));
    try {
      const policy = buildMediaPolicy({ roots: [base] });
      const write = (name: string, data: Uint8Array | string) => {
        const p = join(base, name);
        writeFileSync(p, data);
        return p;
      };

      const badFiles = [
        write("vector.svg", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
        write("page.html", "<!doctype html><script>alert(1)</script>"),
        write("feed.xml", '<?xml version="1.0"?><root/>'),
        write("run.js", "console.log(1)"),
        write("run.sh", "#!/bin/sh\necho hi"),
        write("fake-svg.png", '<svg xmlns="http://www.w3.org/2000/svg"/>'),
        write("fake-html.png", "<html><body>not a png</body></html>"),
        write("fake-html.jpg", "<html>not a jpg</html>"),
        write("fake-html.webp", "RIFF0000HTMLnotwebp"),
        write("fake-html.pdf", "<html>%PDF-1.4 spoofed</html>"),
        write("nul.txt", new Uint8Array([0x41, 0x00, 0x42])),
        write("bad-utf8.md", new Uint8Array([0xff, 0xfe, 0x80, 0x81])),
        write("empty.png", new Uint8Array(0)),
        write("empty.txt", ""),
        write("huge.txt", "a".repeat(CHAT_ATTACH_TEXT_MAX_BYTES + 1)),
      ];

      for (const p of badFiles) {
        expect(checkBotReplyAttachmentPath(p, policy).ok).toBe(false);
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("TOCTOU defense: symlink swap or content spoofing after registration is rejected at serve time", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "sd-br-toctou-")));
    try {
      const ws = join(base, "ws");
      const outside = join(base, "outside");
      mkdirSync(ws, { recursive: true });
      mkdirSync(outside, { recursive: true });

      const target1 = join(ws, "swap-symlink.png");
      const target2 = join(ws, "swap-svg.png");
      const secretOutside = join(outside, "secret.png");
      writeFileSync(target1, makePng());
      writeFileSync(target2, makePng());
      writeFileSync(secretOutside, makePng());

      const registry = new BotReplyAttachmentRegistry(buildMediaPolicy({ roots: [ws] }));
      const r1 = registry.register(target1);
      const r2 = registry.register(target2);
      expect(r1).not.toBeNull();
      expect(r2).not.toBeNull();

      // Attack 1: replace target1 with symlink pointing outside allowed root
      unlinkSync(target1);
      symlinkSync(secretOutside, target1);
      expect(registry.resolve(r1!.id)).toBeNull();

      // Attack 2: overwrite target2 in-place with SVG payload
      writeFileSync(target2, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      expect(registry.resolve(r2!.id)).toBeNull();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("enforces per-message attachment cap (CHAT_ATTACH_MAX_COUNT) and bounded registry LRU eviction", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "sd-br-caps-")));
    try {
      const files: string[] = [];
      for (let i = 0; i < CHAT_ATTACH_MAX_COUNT + 3; i++) {
        const p = join(base, `img-${i}.png`);
        writeFileSync(p, makePng(20 + i * 20, 90, 140));
        files.push(p);
      }

      // Per-message cap
      const regCap = new BotReplyAttachmentRegistry(buildMediaPolicy({ roots: [base] }));
      const raw = files.map((p, i) => `![img${i}](${p})`).join("\n");
      const extracted = extractBotReplyAttachments(raw, regCap);
      expect(extracted.attachments).toHaveLength(CHAT_ATTACH_MAX_COUNT);
      expect(regCap.size).toBe(CHAT_ATTACH_MAX_COUNT);

      // Registry LRU cap (maxEntries = 3)
      const regLru = new BotReplyAttachmentRegistry(buildMediaPolicy({ roots: [base] }), { maxEntries: 3 });
      const e0 = regLru.register(files[0]!)!;
      const e1 = regLru.register(files[1]!)!;
      const e2 = regLru.register(files[2]!)!;
      expect(regLru.size).toBe(3);

      // Touch e0 so e1 becomes the least recently used
      expect(regLru.resolve(e0.id)).not.toBeNull();
      const e3 = regLru.register(files[3]!)!;
      expect(regLru.size).toBe(3);
      expect(regLru.resolve(e1.id)).toBeNull();
      expect(regLru.resolve(e0.id)).not.toBeNull();
      expect(regLru.resolve(e2.id)).not.toBeNull();
      expect(regLru.resolve(e3.id)).not.toBeNull();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("bot reply attachments: end-to-end server sync, HTTP headers, guardRequest, Inbox, and demo media", () => {
  test("OrcaChats.sync extracts bot reply attachments, cleans text, suppresses duplicate recent.said, and serves with strict headers + guardRequest", async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "sd-br-e2e-")));
    try {
      const imgPath = join(base, "result.png");
      const pdfPath = join(base, "report.pdf");
      const mdPath = join(base, "summary.md");
      const evilSvg = join(base, "evil.svg");
      writeFileSync(imgPath, makePng());
      writeFileSync(pdfPath, makeSimplePdf());
      writeFileSync(mdPath, "# Summary\n<script>alert(1)</script>\n", "utf8");
      writeFileSync(evilSvg, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

      const { app, fixture, postJson, getRaw } = makeHarness({ roots: [base] });
      const init = await postJson("/api/agent/thread", { agent: "Forge" });
      const channel = (init.data as AgentThread).selected!;

      const ownerText = "スクリーンとPDFを見せて";
      const sent = await postJson("/api/agent/message", {
        agent: "Forge",
        channel,
        text: ownerText,
        requestId: "req-bot-reply-1",
        confirmSend: true,
      });
      expect(sent.status).toBe(200);

      const botRawReply = [
        "確認お願いします。",
        `![結果](${imgPath})`,
        `[レポート](file://${pdfPath})`,
        `[要約](file://${mdPath})`,
        `![無視されるSVG](${evilSvg})`,
      ].join("\n");

      fixture.reads["chat-bot-reply-1"] = {
        orcaSessionId: "chat-bot-reply-1",
        kind: "chat",
        state: "done",
        entries: [
          { kind: "message", role: "user", text: ownerText },
          { kind: "message", role: "assistant", text: botRawReply },
        ],
      };
      fixture.chats[0]!.lastSaid = botRawReply.replace(/\n+/g, " ");
      fixture.chats[0]!.lastActivityAt = Date.now();

      const synced = await postJson("/api/agent/thread", { agent: "Forge", channel });
      expect(synced.status).toBe(200);
      const thread = synced.data as AgentThread;

      // Duplicate preview suppressed (no raw path in recent.said either)
      expect(thread.recent?.said).toBeUndefined();

      const agentMsg = thread.messages.find((m) => m.role === "agent")!;
      expect(agentMsg).toBeDefined();
      expect(agentMsg.text).toContain("確認お願いします。");
      expect(agentMsg.text).not.toContain(imgPath);
      expect(agentMsg.text).not.toContain(pdfPath);
      expect(agentMsg.text).not.toContain(mdPath);
      expect(agentMsg.attachments).toHaveLength(3);
      expect(agentMsg.attachments!.map((a) => a.name)).toEqual(["result.png", "report.pdf", "summary.md"]);

      // Verify HTTP delivery headers + guardRequest 403
      const [imgAtt, pdfAtt, mdAtt] = agentMsg.attachments! as [ChatAttachment, ChatAttachment, ChatAttachment];

      const imgRes = await getRaw(imgAtt.url!);
      expect(imgRes.status).toBe(200);
      expect(imgRes.headers.get("content-type")).toBe("image/png");
      expect(imgRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(imgRes.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");

      const pdfRes = await getRaw(pdfAtt.url!);
      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
      expect(pdfRes.headers.get("x-content-type-options")).toBe("nosniff");

      const pdfInfoRes = await getRaw(`${pdfAtt.url!}/pdf`);
      expect(pdfInfoRes.status).toBe(200);

      const mdRes = await getRaw(mdAtt.url!);
      expect(mdRes.status).toBe(200);
      expect(mdRes.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(mdRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(mdRes.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(mdRes.headers.get("content-disposition")).toContain("attachment;");

      // guardRequest rejects bad Host / Origin with 403
      const badHost = await getRaw(imgAtt.url!, { host: "evil.example" });
      expect(badHost.status).toBe(403);
      const badOrigin = await getRaw(imgAtt.url!, { origin: "https://evil.example" });
      expect(badOrigin.status).toBe(403);

      // Follow-up identical owner message must NOT steal the previous turn (wireText turn matching works!)
      const sent2 = await postJson("/api/agent/message", {
        agent: "Forge",
        channel,
        text: ownerText,
        requestId: "req-bot-reply-2",
        confirmSend: true,
      });
      expect(sent2.status).toBe(200);
      fixture.reads["chat-bot-reply-1"] = {
        orcaSessionId: "chat-bot-reply-1",
        kind: "chat",
        state: "done",
        entries: [
          { kind: "message", role: "user", text: ownerText },
          { kind: "message", role: "assistant", text: botRawReply },
          { kind: "message", role: "user", text: ownerText },
          { kind: "message", role: "assistant", text: `![second](${imgPath})` },
        ],
      };
      const synced2 = await postJson("/api/agent/thread", { agent: "Forge", channel });
      const agentMsgs = (synced2.data as AgentThread).messages.filter((m) => m.role === "agent");
      expect(agentMsgs).toHaveLength(2);
      expect(agentMsgs[1]!.text).toBe("");
      expect(agentMsgs[1]!.attachments).toHaveLength(1);
      app.inbox?.dispose();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("InboxChats accepts whitelisted uploaded attachmentIds on reply (text + attachment-only) and rejects forged IDs", async () => {
    const { app, postJson, getRaw, uploadInbox } = makeHarness({ roots: [] });
    const channelId = "inbox-ch-att-01";
    const poll1 = await postJson(
      "/api/inbox/chat",
      { agent: "ExternalBot", session: "レビュー", action: "poll", channelId },
      "agent",
    );
    expect(poll1.status).toBe(200);

    const thread1 = await postJson("/api/agent/thread", { agent: "ExternalBot" });
    const chKey = (thread1.data as AgentThread).selected!;
    const sendOwner = await postJson("/api/agent/message", {
      agent: "ExternalBot",
      channel: chKey,
      text: "画像を送って",
      requestId: "owner-req-inbox-1",
      confirmSend: true,
    });
    expect(sendOwner.status).toBe(200);

    const up = await uploadInbox("inbox-shot.png", makePng(), "image/png");
    expect(up.status).toBe(201);
    const attId = up.data.attachment.id as string;

    // Unknown attachmentId is rejected
    const badReply = await postJson(
      "/api/inbox/chat",
      {
        agent: "ExternalBot",
        channelId,
        action: "reply",
        replyTo: "owner-req-inbox-1",
        requestId: "bot-reply-bad",
        text: "",
        attachmentIds: ["f".repeat(32)],
      },
      "agent",
    );
    expect(badReply.status).toBe(400);

    // Valid attachment-only reply succeeds
    const goodReply = await postJson(
      "/api/inbox/chat",
      {
        agent: "ExternalBot",
        channelId,
        action: "reply",
        replyTo: "owner-req-inbox-1",
        requestId: "bot-reply-ok-1",
        text: "",
        attachmentIds: [attId],
      },
      "agent",
    );
    expect(goodReply.status).toBe(200);

    // Replay with same requestId + same attachmentIds is idempotent; different attachmentIds is 409
    const replay = await postJson(
      "/api/inbox/chat",
      {
        agent: "ExternalBot",
        channelId,
        action: "reply",
        replyTo: "owner-req-inbox-1",
        requestId: "bot-reply-ok-1",
        text: "",
        attachmentIds: [attId],
      },
      "agent",
    );
    expect(replay.status).toBe(200);

    const conflict = await postJson(
      "/api/inbox/chat",
      {
        agent: "ExternalBot",
        channelId,
        action: "reply",
        replyTo: "owner-req-inbox-1",
        requestId: "bot-reply-ok-1",
        text: "changed",
        attachmentIds: [attId],
      },
      "agent",
    );
    expect(conflict.status).toBe(409);

    // Browser reads reply with attachment and fetches it
    const thread2 = await postJson("/api/agent/thread", { agent: "ExternalBot", channel: chKey });
    const replyMsg = (thread2.data as AgentThread).messages.find((m) => m.role === "agent")!;
    expect(replyMsg.text).toBe("");
    expect(replyMsg.attachments).toHaveLength(1);
    expect(replyMsg.attachments![0]!.id).toBe(attId);
    const fetched = await getRaw(replyMsg.attachments![0]!.url!);
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-type")).toBe("image/png");
    app.inbox?.dispose();
  });

  test("demo sandbox media serves deterministic 2-page PDF, PNG pages, and safe Markdown notes in memory", async () => {
    const { getRaw } = makeHarness({ roots: [], demoMode: true });

    const pdfRes = await getRaw("/api/sandbox-media/demo-spec-pdf");
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
    expect(pdfRes.headers.get("x-content-type-options")).toBe("nosniff");
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe("%PDF-");

    const infoRes = await getRaw("/api/sandbox-media/demo-spec-pdf/pdf");
    expect(infoRes.status).toBe(200);
    const info = (await infoRes.json()) as { ok: boolean; pages: number; renderer: string };
    expect(info.ok).toBe(true);
    expect(info.pages).toBe(2);

    const page1 = await getRaw("/api/sandbox-media/demo-spec-pdf/pdf/page/1?thumb=1");
    expect(page1.status).toBe(200);
    expect(page1.headers.get("content-type")).toBe("image/png");
    expect(page1.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    const p1Bytes = new Uint8Array(await page1.arrayBuffer());
    expect(Array.from(p1Bytes.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    const page2 = await getRaw("/api/sandbox-media/demo-spec-pdf/pdf/page/2");
    expect(page2.status).toBe(200);
    expect(page2.headers.get("content-type")).toBe("image/png");

    const notes = await getRaw("/api/sandbox-media/demo-release-notes");
    expect(notes.status).toBe(200);
    expect(notes.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(notes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(notes.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(await notes.text()).toContain("Release Review Checklist");
  });
});
