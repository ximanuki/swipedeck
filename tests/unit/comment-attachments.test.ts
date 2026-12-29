import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { encodePng } from "../../scripts/build";
import { createApp, type App } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";
import { HistoryStore } from "../../src/server/history";
import { sanitizeSnapshot } from "../../src/server/history-detail";
import type { RunResult } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { CHAT_ATTACH_ACCEPT, type ChatAttachment } from "../../src/shared/agent-chat";
import type { Card, HistoryDetailResponse, HistoryRecord, HistoryResponse, MediaAsset, QueueResponse } from "../../src/shared/types";
import { installMiniDom } from "./helpers/mini-dom";

const HOST = "127.0.0.1:4177";
const ORIGIN = `http://${HOST}`;
const INBOX_TOKEN = "c".repeat(40);
const tmpRoots: string[] = [];

function makeTmp(prefix = "sd-cm-att-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpRoots.push(dir);
  return dir;
}

afterAll(() => {
  for (const d of tmpRoots) rmSync(d, { recursive: true, force: true });
});

function makePng(): Uint8Array {
  const rgba = new Uint8Array(4 * 4 * 4).fill(180);
  return new Uint8Array(encodePng(4, 4, rgba));
}

function makePdf(): Uint8Array {
  const stream = "BT /F1 16 Tf 40 760 Td (Comment Attachment PDF Page 1) Tj ET";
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

interface SentHandoff {
  args: string[];
  body: string;
  files: string[];
}

function makeHarness(opts: { dir?: string; demo?: boolean; liveEnabled?: boolean } = {}) {
  const sentHandoffs: SentHandoff[] = [];
  const item = {
    number: 84,
    status: "needs-you",
    title: "カードコメント添付の仕様確認",
    description: "従来のコメントシートから画像・PDF・テキストを添付できるようにします。",
    doneMeans: "単体・E2E・実画面確認がすべて完了すること",
    owner: { name: "BuildBot" },
    question: {
      eventId: "evt-cm-84",
      text: "この方針で進めてよいですか？",
      decisions: [
        {
          question: "この方針で進めてよいですか？",
          replies: [
            { label: "進める", recommended: true },
            { label: "調整する" },
          ],
        },
      ],
    },
  };

  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const app = createApp({
    demoMode: !!opts.demo,
    liveEnabled: opts.liveEnabled ?? true,
    demoShareEnabled: false,
    providers: "all",
    publicUrl: null,
    allowedHosts: buildAllowedHosts(""),
    lexiconPath: opts.dir && !opts.demo ? join(opts.dir, "LEXICON.md") : null,
    historyStorePath: opts.demo ? null : opts.dir ? join(opts.dir, "history.json") : null,
    inboxStorePath: opts.demo ? null : opts.dir ? join(opts.dir, "inbox.json") : null,
    chatAttachmentsDir: opts.dir ? join(opts.dir, "chat-attachments") : null,
    inboxToken: INBOX_TOKEN,
    botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
    mediaPolicy: buildMediaPolicy({ roots: opts.dir ? [opts.dir] : [] }),
    runner: async (args) => {
      const cmd = args.slice(0, 2).join(" ");
      if (cmd === "bot list") {
        return ok({ bots: [{ id: "bot-84", name: "BuildBot", paused: false, chats: { count: 1 } }] });
      }
      if (cmd === "bot item") {
        if (args[2] === "list") return ok({ items: [item], counts: { needs_you: 1 } });
        if (args[2] === "show") return ok({ item, events: [] });
      }
      if (cmd === "worktree ps" || cmd === "bot work") return ok({ worktrees: [], items: [] });
      if (cmd === "orchestration send") {
        const bodyIdx = args.indexOf("--body-file");
        const body = bodyIdx >= 0 && args[bodyIdx + 1] ? readFileSync(args[bodyIdx + 1]!, "utf8") : "";
        const files: string[] = [];
        for (let i = 0; i < args.length; i++) {
          if (args[i] === "--file" && args[i + 1]) files.push(args[i + 1]!);
        }
        sentHandoffs.push({ args: [...args], body, files });
        return ok({ delivered: true });
      }
      throw new Error(`unexpected CLI: ${args.join(" ")}`);
    },
  });

  const upload = async (
    name: string,
    bytes: Uint8Array,
    mime?: string,
    endpoint = "/api/comment/attachment",
    hdrOverrides: Record<string, string | null> = {},
  ) => {
    const form = new FormData();
    const file = new File([new Uint8Array(bytes)], name, mime ? { type: mime } : undefined);
    form.append("file", file, name);
    const headers: Record<string, string> = {
      host: HOST,
      origin: ORIGIN,
      "x-swipedeck-token": app.token,
    };
    for (const [k, v] of Object.entries(hdrOverrides)) {
      if (v === null) delete headers[k];
      else headers[k] = v;
    }
    const res = await app.fetch(new Request(`${ORIGIN}${endpoint}`, { method: "POST", headers, body: form }));
    return { status: res.status, headers: res.headers, data: (await res.json()) as any };
  };

  const getRaw = (path: string, hdrs: Record<string, string | null> = {}) => {
    const headers: Record<string, string> = { host: HOST };
    if (path.startsWith("/api/comment/attachment/") || path.startsWith("/api/agent/attachment/")) {
      headers["x-swipedeck-token"] = app.token;
    }
    for (const [k, v] of Object.entries(hdrs)) {
      if (v === null) delete headers[k];
      else headers[k] = v;
    }
    return app.fetch(new Request(`${ORIGIN}${path}`, { headers }));
  };

  const postJson = async (
    path: string,
    body: unknown,
    optsReq: { auth?: "browser" | "agent"; headers?: Record<string, string | null> } = {},
  ) => {
    const headers: Record<string, string> = {
      host: HOST,
      origin: ORIGIN,
      "content-type": "application/json",
    };
    if (optsReq.auth === "agent") headers.authorization = `Bearer ${INBOX_TOKEN}`;
    else headers["x-swipedeck-token"] = app.token;
    for (const [k, v] of Object.entries(optsReq.headers ?? {})) {
      if (v === null) delete headers[k];
      else headers[k] = v;
    }
    const res = await app.fetch(new Request(`${ORIGIN}${path}`, { method: "POST", headers, body: JSON.stringify(body) }));
    return { status: res.status, data: (await res.json()) as any };
  };

  const fetchCards = async (): Promise<Card[]> => {
    const res = await getRaw("/api/queue?mode=live");
    expect(res.status).toBe(200);
    return ((await res.json()) as QueueResponse).cards;
  };

  return { app, sentHandoffs, upload, getRaw, postJson, fetchCards };
}

describe("Clarification attachments", () => {
  const payload = (card: Card) => ({
    cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, mode: "live", confirmLive: true,
    reason: "visual", reasons: ["visual", "why"], visualStyle: "prototype", note: "この画面の例で", requestId: randomUUID(),
  });

  test("Orca receives --file once, path-free machine fields and a history snapshot", async () => {
    const dir = makeTmp();
    const h = makeHarness({ dir });
    try {
      const card = (await h.fetchCards())[0]!;
      const img = (await h.upload("screen.png", makePng(), "image/png")).data.attachment;
      const body = { ...payload(card), attachmentIds: [img.id] };
      expect((await h.postJson("/api/clarify", body)).status).toBe(200);
      expect((await h.postJson("/api/clarify", body)).status).toBe(200);
      expect(h.sentHandoffs).toHaveLength(1);
      const sent = h.sentHandoffs[0]!;
      expect(sent.files).toHaveLength(1);
      expect(readFileSync(sent.files[0]!)).toEqual(Buffer.from(makePng()));
      expect(sent.body).not.toContain(dir);
      const data = JSON.parse(sent.body.split("swipedeck: ").at(-1)!);
      expect(data.attachments).toEqual([{ id: img.id, name: img.name, mime: img.mime, size: img.size, kind: img.kind }]);
      expect(data.reasons).toEqual(["visual", "why"]);
      const row = (await (await h.getRaw("/api/history?limit=5")).json()).items[0];
      expect(row.attachments).toEqual([img]);
      expect((await (await h.getRaw("/api/history/" + encodeURIComponent(row.id))).json()).snapshot.attachments).toEqual([img]);
    } finally { h.app.inbox?.dispose(); }
  });

  test("Inbox persists the attachment and MCP gives the agent its authenticated URL", async () => {
    const dir = makeTmp();
    const h = makeHarness({ dir });
    try {
      const created = await h.postJson("/api/inbox/asks", {
        agent: "ExternalBot", title: "Check", question: "Proceed?", options: [{ label: "Yes" }, { label: "No" }],
      }, { auth: "agent" });
      const ask = created.data.ask;
      const file = (await h.upload("screen.png", makePng(), "image/png")).data.attachment;
      const card = (await h.fetchCards()).find(c => c.id === ask.cardId)!;
      expect((await h.postJson("/api/clarify", { ...payload(card), attachmentIds: [file.id] })).status).toBe(200);
      const restored = makeHarness({ dir });
      try {
        const url = "/api/inbox/attachments/" + file.id;
        const headers = { authorization: "Bearer " + INBOX_TOKEN };
        const poll = await (await restored.getRaw("/api/inbox/asks/" + ask.id, headers)).json();
        expect(poll.ask.resolution.clarify.attachments).toEqual([{ ...file, url }]);
        expect(poll.ask.resolution.summary).toContain(url);
        expect(JSON.stringify(poll)).not.toContain(dir);
        expect((await restored.getRaw(url, headers)).status).toBe(200);
        const listed = await restored.postJson("/mcp", {
          jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_asks", arguments: { status: "all" } },
        }, { auth: "agent", headers: { origin: null } });
        expect(listed.data.result.structuredContent.asks[0].attachments).toEqual([{ ...file, url }]);
        expect(listed.data.result.content[0].text).toContain(file.name);
        const detail = await (await restored.getRaw("/api/history/inbox:" + ask.id)).json();
        expect(detail.snapshot.attachments).toEqual([file]);
      } finally { restored.app.inbox?.dispose(); }
    } finally { h.app.inbox?.dispose(); }
  });

  test("Markdown accepted for comments cannot be sent directly in a clarification", async () => {
    const h = makeHarness({ dir: makeTmp() });
    try {
      const card = (await h.fetchCards())[0]!;
      const file = (await h.upload("notes.MD", new TextEncoder().encode("# hello"), "text/plain")).data.attachment;
      const res = await h.postJson("/api/clarify", { ...payload(card), attachmentIds: [file.id] });
      expect([res.status, res.data.code]).toEqual([400, "markdown_attachment"]);
      expect(h.sentHandoffs).toHaveLength(0);
    } finally { h.app.inbox?.dispose(); }
  });

  for (const [code, ids] of [["unknown_attachment", ["f".repeat(32)]], ["bad_attachments", ["bad"]]] as const) {
    test("clarify rejects " + code + " before dispatch", async () => {
      const h = makeHarness({ dir: makeTmp() });
      try {
        const card = (await h.fetchCards())[0]!;
        const res = await h.postJson("/api/clarify", { ...payload(card), attachmentIds: ids });
        expect([res.status, res.data.code]).toEqual([400, code]);
        expect(h.sentHandoffs).toHaveLength(0);
      } finally { h.app.inbox?.dispose(); }
    });
  }

  test("legacy no-file payload retains its machine fields and no --file", async () => {
    const h = makeHarness({ dir: makeTmp() });
    try {
      const card = (await h.fetchCards())[0]!;
      const res = await h.postJson("/api/clarify", payload(card));
      expect(res.status).toBe(200);
      expect(h.sentHandoffs[0]!.files).toEqual([]);
      expect(JSON.parse(h.sentHandoffs[0]!.body.split("swipedeck: ").at(-1)!)).toEqual({
        v: 1, item: card.itemNumber, ask: card.eventId, kind: "clarify", reason: "visual", reasons: ["visual", "why"],
        visualStyle: "prototype", unknownTerms: [], note: "この画面の例で",
      });
    } finally { h.app.inbox?.dispose(); }
  });
});

describe("Item #384: card comment attachments (Orca, Inbox, Security, History Detail & Demo isolation)", () => {
  test("Orca comment with image + PDF + markdown keeps paths in --file args and out of --body-file, UI and History", async () => {
    const dir = makeTmp("sd-cm-orca-");
    const h = makeHarness({ dir });
    try {
      const cards = await h.fetchCards();
      const card = cards.find((c) => c.id === "orca:BuildBot:84")!;
      expect(card).toBeDefined();

      const upImg = await h.upload("screen-mock.png", makePng(), "image/png");
      const upPdf = await h.upload("review-spec.pdf", makePdf(), "application/pdf");
      const upMd = await h.upload("notes.md", new TextEncoder().encode("# Notes\n<script>alert(1)</script>"), "text/markdown");
      expect(upImg.status).toBe(201);
      expect(upPdf.status).toBe(201);
      expect(upMd.status).toBe(201);

      const img = upImg.data.attachment as ChatAttachment;
      const pdf = upPdf.data.attachment as ChatAttachment;
      const md = upMd.data.attachment as ChatAttachment;
      expect(img.url).toBe(`/api/comment/attachment/${img.id}`);
      expect(pdf.url).toBe(`/api/comment/attachment/${pdf.id}`);
      expect(md.url).toBe(`/api/comment/attachment/${md.id}`);

      // Stored strictly with 0o600 permissions inside chat-attachments/
      const attDir = realpathSync(join(dir, "chat-attachments"));
      expect(statSync(attDir).mode & 0o777).toBe(0o700);
      expect(statSync(join(attDir, `${img.id}.png`)).mode & 0o777).toBe(0o600);

      // Serving headers enforce nosniff + sandbox/PDF CSP + attachment disposition for text
      const servedImg = await h.getRaw(img.url!);
      expect(servedImg.status).toBe(200);
      expect(servedImg.headers.get("x-content-type-options")).toBe("nosniff");
      expect(servedImg.headers.get("content-security-policy")).toContain("sandbox");
      const servedMd = await h.getRaw(md.url!);
      expect(servedMd.status).toBe(200);
      expect(servedMd.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(servedMd.headers.get("content-disposition")?.startsWith("attachment;")).toBe(true);

      // Submit card comment with text + chip + 3 attachments
      const res = await h.postJson("/api/comment", {
        cardId: card.id,
        botName: card.botName,
        itemNumber: card.itemNumber,
        text: "画像とPDFとメモを添付しました。こちらで調整してください。",
        chips: ["方向性OK・細部だけ直して"],
        attachmentIds: [img.id, pdf.id, md.id],
        mode: "live",
        confirmLive: true,
        requestId: `req-${randomUUID().slice(0, 12)}`,
      });
      expect(res.status).toBe(200);
      expect(res.data.ok).toBe(true);
      expect(res.data.sent).toBe(true);
      expect(res.data.wakeTriggered).toBe(true);
      expect(JSON.stringify(res.data)).not.toContain(dir);

      // The canonical paths belong only in --file argv.
      expect(h.sentHandoffs).toHaveLength(1);
      const sent = h.sentHandoffs[0]!;
      expect(sent.files).toEqual([
        join(attDir, `${img.id}.png`),
        join(attDir, `${pdf.id}.pdf`),
        join(attDir, `${md.id}.md`),
      ]);
      expect(sent.body).toContain("SwipeDuck で #84");
      expect(sent.body).toContain("[添付ファイル]");
      expect(sent.body).toContain(`- screen-mock.png (image/png,`);
      expect(sent.body).toContain("review-spec.pdf");
      expect(sent.body).toContain("notes.md");
      expect(sent.body).not.toContain(attDir);
      expect(sent.body).not.toContain(dir);
      expect(sent.body).not.toContain("chat-attachments");
      // clearDirective line must NOT include local paths
      const directiveLine = sent.body.split("\n").find((l) => l.includes("orca bot item set 84")) ?? "";
      expect(directiveLine).toContain("(添付3件)");
      expect(directiveLine).not.toContain(dir);

      // Verify GET /api/history & GET /api/history/:id expose safe attachment metadata & ZERO local paths
      const histRes = await h.getRaw("/api/history?limit=10");
      expect(histRes.status).toBe(200);
      const hist = (await histRes.json()) as HistoryResponse;
      expect(hist.items).toHaveLength(1);
      expect(JSON.stringify(hist)).not.toContain(dir);
      expect(JSON.stringify(hist)).not.toContain("chat-attachments");
      expect(hist.items[0]!.attachments?.map((a) => a.id)).toEqual([img.id, pdf.id, md.id]);

      const detailRes = await h.getRaw(`/api/history/${encodeURIComponent(hist.items[0]!.id)}`);
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as HistoryDetailResponse;
      expect(detail.detailSource).toBe("snapshot");
      expect(detail.snapshot?.attachments?.map((a) => ({ id: a.id, name: a.name, kind: a.kind, url: a.url }))).toEqual([
        { id: img.id, name: "screen-mock.png", kind: "image", url: `/api/comment/attachment/${img.id}` },
        { id: pdf.id, name: "review-spec.pdf", kind: "pdf", url: `/api/comment/attachment/${pdf.id}` },
        { id: md.id, name: "notes.md", kind: "text", url: `/api/comment/attachment/${md.id}` },
      ]);
      expect(JSON.stringify(detail)).not.toContain(dir);
      expect(JSON.stringify(detail)).not.toContain("realPath");
      expect(JSON.stringify(detail)).not.toContain("[添付ファイル]");

      // Verify persistence across restart + tampered history.json path stripping
      const histPath = join(dir, "history.json");
      const rawStored = JSON.parse(readFileSync(histPath, "utf8"));
      rawStored.items[0].attachments.push({
        id: "a".repeat(32),
        name: "evil.png",
        mime: "image/png",
        kind: "image",
        size: 100,
        url: "javascript:alert(1)",
        realPath: "/etc/passwd",
      });
      writeFileSync(histPath, JSON.stringify(rawStored));
      const reloaded = new HistoryStore({ path: histPath });
      const rec = reloaded.list(5)[0]!;
      expect(rec.attachments).toHaveLength(3);
      expect(JSON.stringify(rec)).not.toContain("javascript:");
      expect(JSON.stringify(rec)).not.toContain("/etc/passwd");
    } finally {
      h.app.inbox?.dispose();
    }
  });

  test("Attachments-only comment (empty text & chips) generates natural fallback wording on Orca", async () => {
    const dir = makeTmp("sd-cm-only-");
    const h = makeHarness({ dir });
    try {
      const cards = await h.fetchCards();
      const card = cards[0]!;
      const img = (await h.upload("only-img.png", makePng(), "image/png")).data.attachment as ChatAttachment;
      const pdf = (await h.upload("only-doc.pdf", makePdf(), "application/pdf")).data.attachment as ChatAttachment;

      const res = await h.postJson("/api/comment", {
        cardId: card.id,
        botName: card.botName,
        itemNumber: card.itemNumber,
        text: "   ",
        chips: [],
        attachmentIds: [img.id, pdf.id],
        mode: "live",
        confirmLive: true,
        requestId: `req-${randomUUID().slice(0, 12)}`,
      });
      expect(res.status).toBe(200);
      expect(h.sentHandoffs).toHaveLength(1);
      expect(h.sentHandoffs[0]!.body).toContain("添付ファイル 2 件を送信しました");
      expect(h.sentHandoffs[0]!.files).toHaveLength(2);

      const hist = (await (await h.getRaw("/api/history?limit=5")).json()) as HistoryResponse;
      expect(hist.items[0]!.summary).toBe("添付ファイル 2 件を送信しました");
      expect(hist.items[0]!.attachments).toHaveLength(2);
    } finally {
      h.app.inbox?.dispose();
    }
  });

  test("Rejects invalid attachmentIds, traversal, duplicates, >6 limit, unknown IDs, empty comments, and forged Origin/CSRF", async () => {
    const dir = makeTmp("sd-cm-sec-");
    const h = makeHarness({ dir });
    try {
      const cards = await h.fetchCards();
      const card = cards[0]!;
      const base = {
        cardId: card.id,
        botName: card.botName,
        itemNumber: card.itemNumber,
        text: "check",
        chips: [],
        mode: "live" as const,
        confirmLive: true,
      };

      // Forbidden upload types, XXE SVG spoof & origin/CSRF
      expect((await h.upload("xxe.svg", new TextEncoder().encode('<!DOCTYPE svg [<!ENTITY xxe "boom">]><svg>&xxe;</svg>'), "image/svg+xml")).status).toBe(415);
      expect((await h.upload("x.html", new TextEncoder().encode("<html>hi</html>"), "text/html")).status).toBe(415);
      expect((await h.upload("x.zip", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]), "application/zip")).status).toBe(415);
      expect((await h.upload("ok.png", makePng(), "image/png", "/api/comment/attachment", { origin: "https://evil.example" })).status).toBe(403);
      expect((await h.upload("ok.png", makePng(), "image/png", "/api/comment/attachment", { "x-swipedeck-token": null })).status).toBe(403);

      // Invalid attachmentIds shapes & traversal -> 400
      for (const badIds of [
        "not-an-array",
        ["../index.json"],
        ["..%2Fetc%2Fpasswd"],
        ["A".repeat(32)],
        ["0".repeat(31)],
        ["0".repeat(32), "0".repeat(32)], // duplicate
      ]) {
        const r = await h.postJson("/api/comment", { ...base, attachmentIds: badIds });
        expect(r.status).toBe(400);
        expect(r.data.code).toBe("bad_attachments");
      }

      // Unknown valid-hex ID -> 400 unknown_attachment
      const unknown = await h.postJson("/api/comment", { ...base, attachmentIds: ["f".repeat(32)] });
      expect(unknown.status).toBe(400);
      expect(unknown.data.code).toBe("unknown_attachment");

      // > 6 attachments -> 400 too_many_attachments
      const ids: string[] = [];
      for (let i = 0; i < 7; i++) {
        const u = await h.upload(`f${i}.txt`, new TextEncoder().encode(`line ${i}`), "text/plain");
        expect(u.status).toBe(201);
        ids.push(u.data.attachment.id);
      }
      const tooMany = await h.postJson("/api/comment", { ...base, attachmentIds: ids });
      expect(tooMany.status).toBe(400);
      expect(tooMany.data.code).toBe("too_many_attachments");

      // Empty text + empty chips + empty attachmentIds -> 400 empty
      const empty = await h.postJson("/api/comment", { ...base, text: "", chips: [], attachmentIds: [] });
      expect(empty.status).toBe(400);
      expect(empty.data.code).toBe("empty");

      // Origin mismatch & missing CSRF on POST /api/comment -> 403
      const badOrigin = await h.postJson(
        "/api/comment",
        { ...base, attachmentIds: [ids[0]!] },
        { headers: { origin: "https://evil.example" } },
      );
      expect(badOrigin.status).toBe(403);
      const noCsrf = await h.postJson(
        "/api/comment",
        { ...base, attachmentIds: [ids[0]!] },
        { headers: { "x-swipedeck-token": null } },
      );
      expect(noCsrf.status).toBe(403);

      // Nothing was dispatched to Orca
      expect(h.sentHandoffs).toHaveLength(0);
    } finally {
      h.app.inbox?.dispose();
    }
  });

  test("Inbox (HTTP/MCP) comment includes structured attachment metadata without local paths and allows Bearer fetch", async () => {
    const dir = makeTmp("sd-cm-inbox-");
    const h = makeHarness({ dir });
    try {
      const created = await h.postJson(
        "/api/inbox/asks",
        {
          agent: "ExternalBot",
          title: "外部エージェント向け確認",
          question: "この仕様で実装を進めますか？",
          options: [{ label: "OK" }, { label: "見直す" }],
        },
        { auth: "agent" },
      );
      expect(created.status).toBe(201);
      const ask = created.data.ask;

      const upImg = await h.upload("wireframe.png", makePng(), "image/png");
      const upJson = await h.upload("tokens.json", new TextEncoder().encode('{"accent":"#225CA8"}'), "application/json");
      const img = upImg.data.attachment as ChatAttachment;
      const jsonFile = upJson.data.attachment as ChatAttachment;

      // Attachments-only comment on Inbox ask
      const commentRes = await h.postJson("/api/comment", {
        cardId: ask.cardId,
        botName: ask.agent,
        itemNumber: ask.itemNumber,
        text: "",
        chips: [],
        attachmentIds: [img.id, jsonFile.id],
        mode: "live",
        confirmLive: true,
        requestId: `req-${randomUUID().slice(0, 12)}`,
      });
      expect(commentRes.status).toBe(200);

      // Agent reads ask resolution via Bearer token
      const pollRes = await h.getRaw(`/api/inbox/asks/${ask.id}`, { authorization: `Bearer ${INBOX_TOKEN}` });
      expect(pollRes.status).toBe(200);
      const poll = await pollRes.json();
      expect(poll.ask.status).toBe("comment");
      expect(poll.ask.resolution.comment.attachments).toHaveLength(2);
      expect(poll.ask.resolution.comment.attachments[0]).toEqual({
        id: img.id,
        name: "wireframe.png",
        mime: "image/png",
        kind: "image",
        size: img.size,
        url: `/api/inbox/attachments/${img.id}`,
      });
      // Zero local filesystem paths in Inbox payload
      expect(JSON.stringify(poll)).not.toContain(dir);
      expect(JSON.stringify(poll)).not.toContain("chat-attachments");
      const listed = await h.postJson("/mcp", {
        jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_asks", arguments: { status: "all" } },
      }, { auth: "agent", headers: { origin: null } });
      expect(listed.status).toBe(200);
      const row = listed.data.result.structuredContent.asks[0];
      expect(row.wakeTriggered).toBe(true);
      expect(row.attachments).toEqual(poll.ask.resolution.comment.attachments);
      expect(row.answerSummary).toContain("Attachments (2): wireframe.png, tokens.json");
      expect(listed.data.result.content[0].text).toContain(row.answerSummary);

      // External agent can download attachment bytes via Bearer-protected /api/inbox/attachments/:id
      const unauthDl = await h.getRaw(`/api/inbox/attachments/${jsonFile.id}`);
      expect(unauthDl.status).toBe(401);
      const wrongBearerDl = await h.getRaw(`/api/inbox/attachments/${jsonFile.id}`, {
        authorization: "Bearer wrong-token",
      });
      expect(wrongBearerDl.status).toBe(401);
      const authDl = await h.getRaw(`/api/inbox/attachments/${jsonFile.id}`, {
        authorization: `Bearer ${INBOX_TOKEN}`,
      });
      expect(authDl.status).toBe(200);
      expect(authDl.headers.get("x-content-type-options")).toBe("nosniff");
      expect(authDl.headers.get("cache-control")).toBe("no-store");
      expect(await authDl.text()).toBe('{"accent":"#225CA8"}');

      // History detail for inbox ask includes the attachments with same-origin browser URLs and zero paths
      const detailRes = await h.getRaw(`/api/history/inbox:${ask.id}`);
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as HistoryDetailResponse;
      expect(detail.snapshot?.attachments?.map((a) => a.id)).toEqual([img.id, jsonFile.id]);
      expect(detail.snapshot?.attachments?.[0]?.url).toBe(`/api/comment/attachment/${img.id}`);
      expect(JSON.stringify(detail)).not.toContain(dir);
      // Nothing the screen loads names the agents' route (the Android app leaves it out on that ground).
      for (const path of ["/api/queue", "/api/history", `/api/history/inbox:${ask.id}`]) {
        const res = await h.getRaw(path);
        expect(res.status, path).toBe(200);
        expect(await res.text(), path).not.toContain("/api/inbox/attachments");
      }
    } finally {
      h.app.inbox?.dispose();
    }
  });

  test("Demo mode isolates comment attachments strictly in-memory (zero disk writes, full history detail round-trip)", async () => {
    const dir = makeTmp("sd-cm-demo-");
    // Even with liveEnabled: false (guest demo-share config) and chatAttachmentsDir set, demo must NEVER write to disk!
    const h = makeHarness({ dir, demo: true, liveEnabled: false });
    try {
      // Agent chat attachment endpoint remains 403 in demo mode
      expect((await h.upload("no.png", makePng(), "image/png", "/api/agent/attachment")).status).toBe(403);

      // Comment attachment endpoint works strictly in-memory
      const upImg = await h.upload("demo-shot.png", makePng(), "image/png");
      const upPdf = await h.upload("demo-spec.pdf", makePdf(), "application/pdf");
      const upTxt = await h.upload("demo-note.txt", new TextEncoder().encode("demo memory note"), "text/plain");
      expect(upImg.status).toBe(201);
      expect(upPdf.status).toBe(201);
      expect(upTxt.status).toBe(201);

      // Zero files written to disk!
      expect(existsSync(join(dir, "chat-attachments"))).toBe(false);
      expect(existsSync(join(dir, "history.json"))).toBe(false);

      const cards = await h.fetchCards();
      expect(cards.length).toBeGreaterThan(0);
      const card = cards[0]!;

      const res = await h.postJson("/api/comment", {
        cardId: card.id,
        botName: card.botName,
        itemNumber: card.itemNumber,
        text: "デモ環境での添付テスト",
        chips: [],
        attachmentIds: [upImg.data.attachment.id, upPdf.data.attachment.id, upTxt.data.attachment.id],
        mode: "live",
        confirmLive: true,
        requestId: `req-${randomUUID().slice(0, 12)}`,
      });
      expect(res.status).toBe(200);
      expect(res.data.sandbox).toBe(true);
      expect(h.sentHandoffs).toHaveLength(0);

      // History list + detail + in-memory asset download all work
      const hist = (await (await h.getRaw("/api/history?limit=5")).json()) as HistoryResponse;
      expect(hist.items).toHaveLength(1);
      const detail = (await (await h.getRaw(`/api/history/${encodeURIComponent(hist.items[0]!.id)}`)).json()) as HistoryDetailResponse;
      expect(detail.snapshot?.attachments).toHaveLength(3);
      expect(JSON.stringify(detail)).not.toContain(dir);

      const imgRes = await h.getRaw(detail.snapshot!.attachments![0]!.url!);
      expect(imgRes.status).toBe(200);
      expect(imgRes.headers.get("content-type")).toBe("image/png");
      expect(imgRes.headers.get("x-content-type-options")).toBe("nosniff");

      const txtRes = await h.getRaw(detail.snapshot!.attachments![2]!.url!);
      expect(txtRes.status).toBe(200);
      expect(await txtRes.text()).toBe("demo memory note");

      // Still zero disk writes
      expect(existsSync(join(dir, "chat-attachments"))).toBe(false);
    } finally {
      h.app.inbox?.dispose();
    }
  });

  test("Built index.html has native <label> + full-bleed <input type=file> for #commentAttach (Android APK v0.4.0 safe) and 1-line initial composer", () => {
    const root = resolve(import.meta.dir, "../..");
    const html = readFileSync(join(root, "public/index.html"), "utf8");
    const match = /<label id="commentAttach"[^>]*>([\s\S]*?)<\/label>/.exec(html);
    expect(match).not.toBeNull();
    const inner = match![1]!;
    expect(inner).toContain('id="commentAttachInput"');
    expect(inner).toContain('type="file"');
    expect(inner).toContain("multiple");
    expect(inner).toContain(`accept="${CHAT_ATTACH_ACCEPT}"`);
    expect(inner).not.toMatch(/\bhidden\b/);
    expect(html).toContain('<div class="dr-composer" id="commentComposer" data-multiline="false">');
    expect(html).toMatch(/<textarea id="commentInput"[^>]*rows="1"/);

    // Built CSS uses keyboard-only :has(> input:focus-visible) instead of :focus-within on #drawer .dr-attach
    const css = readFileSync(join(root, "public/styles.css"), "utf8");
    expect(css).toContain("#drawer .dr-attach:has(> input:focus-visible)");
    expect(css).not.toContain("#drawer .dr-attach:focus-within");
    for (const id of ["chatTextPreview", "historyTextPreview"]) {
      expect(css).toMatch(new RegExp(`html[^{}]*data-design="eight"[^{}]*data-design="terminal"[^{}]*#${id}[^{}]*\\{[^}]*border-radius: 0;`));
    }
  });

  test("VoiceDrawer blurs #commentAttachInput on file picker change and cancel so no focus ring lingers", async () => {
    const dom = installMiniDom({ language: "ja-JP" });
    try {
      const { VoiceDrawer } = await import("../../src/client/voice-drawer");
      const mk = (tag: string) => dom.document.createElement(tag) as any;
      const attachBtn = mk("label");
      const attachInput = mk("input");
      let blurCount = 0;
      attachInput.blur = () => {
        blurCount++;
      };
      attachInput.files = [];
      attachBtn.append(attachInput);
      const backdrop = mk("div");
      backdrop.hidden = true;
      const drawerEl = mk("div");
      backdrop.append(drawerEl);

      new VoiceDrawer(
        {
          backdrop,
          drawer: drawerEl,
          title: mk("h2"),
          label: mk("label"),
          target: mk("div"),
          stale: mk("div"),
          chips: mk("div"),
          input: mk("textarea"),
          voiceBtn: mk("button"),
          voiceText: mk("span"),
          voiceStatus: mk("div"),
          noteSave: mk("button"),
          noteClear: mk("button"),
          send: mk("button"),
          close: mk("button"),
          attachBtn,
          attachInput,
        },
        () => {},
        () => {},
        () => {},
        undefined,
        null,
      );

      attachInput.dispatchEvent({ type: "change" });
      expect(blurCount).toBe(1);
      attachInput.dispatchEvent({ type: "cancel" });
      expect(blurCount).toBe(2);
    } finally {
      dom.restore();
    }
  });

  test("VoiceDrawer.fitInput() starts at 1 line, grows progressively up to 4 lines, scrolls past 4 lines, and resets on clear", async () => {
    const dom = installMiniDom({ language: "ja-JP" });
    try {
      const { VoiceDrawer } = await import("../../src/client/voice-drawer");
      const mk = (tag: string) => dom.document.createElement(tag) as any;
      const composer = mk("div");
      composer.className = "dr-composer";
      composer.dataset.multiline = "false";
      const input = mk("textarea");
      input.value = "";
      let simScrollHeight = 44;
      Object.defineProperty(input, "scrollHeight", {
        get: () => simScrollHeight,
        configurable: true,
      });
      composer.append(input);
      const backdrop = mk("div");
      backdrop.hidden = true;
      const drawerEl = mk("div");
      drawerEl.append(composer);
      backdrop.append(drawerEl);

      const drawer = new VoiceDrawer(
        {
          backdrop,
          drawer: drawerEl,
          title: mk("h2"),
          label: mk("label"),
          target: mk("div"),
          stale: mk("div"),
          chips: mk("div"),
          composer,
          input,
          voiceBtn: mk("button"),
          voiceText: mk("span"),
          voiceStatus: mk("div"),
          noteSave: mk("button"),
          noteClear: mk("button"),
          send: mk("button"),
          close: mk("button"),
        },
        () => {},
        () => {},
        () => {},
        undefined,
        null,
      );

      // 1) Empty initial open -> 1-line 44px, multiline=false
      drawer.open(undefined, "");
      expect(input.style.height).toBe("44px");
      expect(input.style.overflowY).toBe("hidden");
      expect(composer.dataset.multiline).toBe("false");

      // 2) Single short line -> stays 44px, multiline=false
      input.value = "短いコメント";
      simScrollHeight = 44;
      drawer.fitInput();
      expect(input.style.height).toBe("44px");
      expect(input.style.overflowY).toBe("hidden");
      expect(composer.dataset.multiline).toBe("false");

      // 3) 2 lines -> 68px, multiline=true, overflow hidden
      input.value = "1行目\n2行目";
      simScrollHeight = 68;
      drawer.fitInput();
      expect(input.style.height).toBe("68px");
      expect(input.style.overflowY).toBe("hidden");
      expect(composer.dataset.multiline).toBe("true");

      // 4) 3 lines -> 92px, multiline=true, overflow hidden
      input.value = "1行目\n2行目\n3行目";
      simScrollHeight = 92;
      drawer.fitInput();
      expect(input.style.height).toBe("92px");
      expect(input.style.overflowY).toBe("hidden");
      expect(composer.dataset.multiline).toBe("true");

      // 5) 4 lines -> 116px cap, overflow hidden
      input.value = "1行目\n2行目\n3行目\n4行目";
      simScrollHeight = 116;
      drawer.fitInput();
      expect(input.style.height).toBe("116px");
      expect(input.style.overflowY).toBe("hidden");
      expect(composer.dataset.multiline).toBe("true");

      // 6) 6 lines -> stays capped at 116px and enables internal scroll
      input.value = "1\n2\n3\n4\n5\n6";
      simScrollHeight = 164;
      drawer.fitInput();
      expect(input.style.height).toBe("116px");
      expect(input.style.overflowY).toBe("auto");
      expect(composer.dataset.multiline).toBe("true");

      // 7) Clearing value -> immediately resets back to 1-line 44px
      input.value = "";
      simScrollHeight = 44;
      drawer.fitInput();
      expect(input.style.height).toBe("44px");
      expect(input.style.overflowY).toBe("hidden");
      expect(composer.dataset.multiline).toBe("false");
    } finally {
      dom.restore();
    }
  });

  test("History Detail DOM renderer displays path-free attachments and routes image/PDF/text clicks safely", async () => {
    const dom = installMiniDom({ language: "ja-JP" });
    try {
      const { renderHistoryDetailBody } = await import("../../src/client/history-detail");
      const container = dom.document.createElement("div") as unknown as HTMLElement;
      const openedMedia: Array<{ assets: MediaAsset[]; index: number }> = [];
      const openedText: ChatAttachment[] = [];

      const atts: ChatAttachment[] = [
        { id: "1".repeat(32), name: "shot.png", mime: "image/png", kind: "image", size: 2048, url: `/api/comment/attachment/${"1".repeat(32)}` },
        { id: "2".repeat(32), name: "spec.pdf", mime: "application/pdf", kind: "pdf", size: 8192, url: `/api/comment/attachment/${"2".repeat(32)}` },
        { id: "3".repeat(32), name: "memo.md", mime: "text/markdown", kind: "text", size: 512, url: `/api/comment/attachment/${"3".repeat(32)}` },
      ];
      const record: HistoryRecord = {
        id: "orca:abc12345",
        cardId: "orca:BuildBot:84",
        source: "orca",
        agent: "BuildBot",
        itemNumber: 84,
        title: "添付付きコメント履歴",
        kind: "comment",
        summary: "画像とPDFを確認してください",
        answeredAt: Date.now(),
        attachments: atts,
      };
      const snap = sanitizeSnapshot({
        question: "この方針で進めますか？",
        attachments: atts,
      });

      renderHistoryDetailBody(container, {
        record,
        status: "ready",
        detailSource: "snapshot",
        snapshot: snap,
        attachmentHandlers: {
          onOpenMedia: (assets, index) => openedMedia.push({ assets, index }),
          onOpenText: (att) => openedText.push(att),
        },
      });

      const attBox = container.querySelector('[data-testid="history-detail-attachments"]');
      expect(attBox).not.toBeNull();
      const imgBtn = container.querySelector<HTMLButtonElement>('[data-testid="chat-att-image"]');
      const pdfBtn = container.querySelector<HTMLButtonElement>('[data-testid="chat-att-pdf"]');
      const txtBtn = container.querySelector<HTMLButtonElement>('[data-testid="chat-att-text"]');
      expect(imgBtn).not.toBeNull();
      expect(pdfBtn).not.toBeNull();
      expect(txtBtn).not.toBeNull();

      imgBtn!.click();
      pdfBtn!.click();
      txtBtn!.click();
      expect(openedMedia).toHaveLength(2);
      expect(openedMedia[0]!.index).toBe(0);
      expect(openedMedia[1]!.index).toBe(1);
      expect(openedMedia[1]!.assets[1]!.kind).toBe("pdf");
      expect(openedText).toHaveLength(1);
      expect(openedText[0]!.name).toBe("memo.md");
    } finally {
      dom.restore();
    }
  });
});
