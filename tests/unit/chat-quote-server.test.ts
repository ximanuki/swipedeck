// #414 quote reply through the real HTTP routes with an in-memory Orca runner (no real `orca`).
import { afterEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodePng } from "../../scripts/build";
import { createApp } from "../../src/server";
import type { RawAgentReadResult } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import type { RunResult } from "../../src/server/orca-adapter";
import type { AgentThread, ChatReceipt } from "../../src/shared/agent-chat";

const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
const AZARA = { id: "azara-bot", name: "Azara" };
const BOLT = { id: "bolt-bot", name: "Bolt" };
const C1 = digest("orca", AZARA.id, AZARA.name, "chat-c1");
const C2 = digest("orca", AZARA.id, AZARA.name, "chat-c2");
const B1 = digest("orca", BOLT.id, BOLT.name, "chat-b1");
const M1_TEXT = "LLM-Wikiの自動マージ設定、Forgeへ依頼済みです。";
// Local-time constructor: the wire shows local HH:MM, so this reads 08:30 under any TZ (bun test defaults to UTC).
const M1_AT = new Date(2026, 11, 15, 8, 30, 0).getTime();
const SECRET_PATH = "/Users/x/secret.png";
const ATT_ID = "0123456789abcdef0123456789abcdef";
const C1_WIRE = "[引用返信: Azara 08:30の発言]\n> LLM-Wikiの自動マージ設定、Forgeへ依頼済みです。\n[引用ここまで]\n\nこっち優先で";

const row = (id: string, channel: string, agent: string, chat: string, extra: Record<string, unknown>) => ({
  id, agent, channel, title: chat, source: "orca", role: "agent", status: "received", text: "", at: M1_AT, ...extra,
});
const seedRows = () => [
  row("m1-agent-0001", C1, AZARA.name, "Home", { text: M1_TEXT }),
  row("m2-other-chan", C2, AZARA.name, "Side", { text: "別チャンネルの発言" }),
  row("m3-other-agent", B1, BOLT.name, "Home", { text: "別エージェントの発言" }),
  row("m4-wire-paths", C1, AZARA.name, "Home", { text: "画像を確認しました", at: M1_AT + 60_000, wireText: "画像を確認しました\n" + SECRET_PATH }),
  row("m5-only-files", C1, AZARA.name, "Home", {
    text: "", at: M1_AT + 120_000,
    attachments: [{ id: ATT_ID, name: "a.png", mime: "image/png", kind: "image", size: 10, url: `/api/agent/attachment/${ATT_ID}` }],
  }),
  row("m6-owner-said", C1, AZARA.name, "Home", { role: "owner", text: "オーナーの過去発言", at: M1_AT + 180_000, transport: "agent" }),
];

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

function harness(opts: { dir?: string; seed?: boolean; lastAsked?: Partial<Record<string, string>> } = {}) {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), "sd-quote-"));
  if (!opts.dir) dirs.push(dir);
  const logPath = join(dir, "history.json.messages");
  if (opts.seed !== false && !opts.dir) writeFileSync(logPath, JSON.stringify({ v: 1, rows: seedRows() }) + "\n");
  const secret = randomUUID() + randomUUID();
  const origin = "http://127.0.0.1";
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const now = Date.now();
  const fx = {
    chats: {
      Azara: [
        { id: "chat-c1", title: "Home", home: true, lastActivityAt: now, lastAsked: opts.lastAsked?.["chat-c1"] ?? "", lastSaid: opts.lastAsked?.["chat-c1"] ? "返信の要約" : "" },
        { id: "chat-c2", title: "Side", home: false, lastActivityAt: now, lastAsked: "", lastSaid: "" },
      ],
      Bolt: [{ id: "chat-b1", title: "Home", home: true, lastActivityAt: now, lastAsked: "", lastSaid: "" }],
    } as Record<string, any[]>,
    reads: {} as Record<string, RawAgentReadResult>,
    sent: [] as string[],
    rejectNext: 0,
    hold: null as null | Promise<void>,
  };
  const app = createApp({
    demoMode: false, liveEnabled: true, demoShareEnabled: false, providers: "all", publicUrl: null,
    allowedHosts: ["127.0.0.1"], lexiconPath: null, historyStorePath: join(dir, "history.json"),
    chatAttachmentsDir: join(dir, "chat-attachments"), inboxStorePath: null, inboxToken: secret,
    botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }), mediaPolicy: { roots: [], denied: [] },
    runner: async (args) => {
      switch (args.slice(0, 2).join(" ")) {
        case "bot list": return ok({ bots: [{ ...AZARA, paused: false }, { ...BOLT, paused: false }] });
        case "bot chats": { const bot = args[args.indexOf("--bot") + 1]!; return ok({ bot, chats: fx.chats[bot] ?? [] }); }
        case "bot item": return ok({ items: [], counts: {} });
        case "agent read": return ok(fx.reads[args[2]!] ?? { orcaSessionId: args[2], kind: "chat", state: "done", entries: [] });
        case "agent send": {
          if (fx.hold) await fx.hold;
          const text = args.find((a) => a.startsWith("--text="))!.slice("--text=".length);
          fx.sent.push(text);
          if (fx.rejectNext > 0) { fx.rejectNext--; return { code: 1, stdout: "", stderr: "refused" }; }
          return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
        }
        default: throw new Error("unexpected CLI: " + args.join(" "));
      }
    },
  });
  const call = async (path: string, body: unknown, auth: "browser" | "agent" = "browser") => {
    const headers: Record<string, string> = { host: "127.0.0.1", origin, "content-type": "application/json" };
    if (auth === "browser") headers["x-swipedeck-token"] = app.token;
    else headers.authorization = "Bearer " + secret;
    const res = await app.fetch(new Request(origin + path, { method: "POST", headers, body: JSON.stringify(body) }));
    return { status: res.status, text: await res.clone().text(), data: (await res.json()) as any };
  };
  const thread = async (agent = AZARA.name, channel = C1) => (await call("/api/agent/thread", { agent, channel })).data as AgentThread;
  const send = (body: Record<string, unknown>) =>
    call("/api/agent/message", { agent: AZARA.name, channel: C1, text: "こっち優先で", requestId: "req-" + randomUUID().slice(0, 8), confirmSend: true, ...body });
  const upload = async () => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array(encodePng(1, 1, new Uint8Array([0, 0, 0, 255])))], "shot.png", { type: "image/png" }), "shot.png");
    const res = await app.fetch(new Request(origin + "/api/agent/attachment", { method: "POST", headers: { host: "127.0.0.1", origin, "x-swipedeck-token": app.token }, body: form }));
    return ((await res.json()) as any).attachment as { id: string };
  };
  const rows = () => (JSON.parse(readFileSync(logPath, "utf8")).rows as any[]);
  const referenced = (id: string) => {
    try { return (JSON.parse(readFileSync(join(dir, "chat-attachments", "index.json"), "utf8")).items as any[]).find((i) => i.id === id)?.referenced; }
    catch { return undefined; }
  };
  return { app, dir, fx, call, thread, send, upload, rows, referenced, logPath };
}

describe("A. server validation", () => {
  test("A1/C1/C5/A13 accepted quote: server snapshot, exact wire, plain text and no wireText leak", async () => {
    const h = harness();
    await h.thread();
    const res = await h.send({ quote: { messageId: "m1-agent-0001" } });
    expect(res.status).toBe(200);
    const receipt = res.data as ChatReceipt;
    expect(receipt.message.quote).toEqual({ messageId: "m1-agent-0001", role: "agent", at: M1_AT, snippet: M1_TEXT });
    expect(Object.keys(receipt.message.quote!).sort()).toEqual(["at", "messageId", "role", "snippet"]);
    expect(receipt.message.text).toBe("こっち優先で");
    expect(h.fx.sent).toEqual([C1_WIRE]);
    expect(res.text).not.toContain("wireText");
    const t = await h.thread();
    expect(JSON.stringify(t)).not.toContain("wireText");
    expect(JSON.stringify(t)).not.toContain("[引用返信:");
    expect(t.messages.find((m) => m.id === receipt.message.id)!.quote).toEqual(receipt.message.quote);
    const saved = h.rows().find((r) => r.id === receipt.message.id);
    expect(saved.wireText).toBe(C1_WIRE);
    expect(saved.text).toBe("こっち優先で");
  });

  test("A2/A3/A4/A5/A7 foreign channel, foreign agent, missing and sending ids get one identical refusal with no side effect", async () => {
    const h = harness();
    await h.thread();
    const att = await h.upload();
    const before = h.rows().length;
    const refusals: Array<{ status: number; body: string }> = [];
    for (const messageId of ["m2-other-chan", "m3-other-agent", "missing-00001"]) {
      const res = await h.send({ quote: { messageId }, attachmentIds: [att.id], requestId: "req-same-0001" });
      refusals.push({ status: res.status, body: res.text });
    }
    expect(refusals[0]).toEqual({ status: 409, body: refusals[0]!.body });
    expect(refusals[0]!.body).toContain("quote_unavailable");
    expect(refusals[1]).toEqual(refusals[0]!);
    expect(refusals[2]).toEqual(refusals[0]!);
    expect(h.rows().length).toBe(before);
    expect(h.fx.sent).toHaveLength(0);
    expect(h.referenced(att.id)).toBe(false);

    // A5: a row still `sending` cannot be quoted.
    let release!: () => void;
    h.fx.hold = new Promise<void>((r) => { release = r; });
    const pending = h.send({ text: "まだ送信中", requestId: "req-inflight-1" });
    await Bun.sleep(20);
    expect(h.rows().find((r) => r.id === "req-inflight-1")?.status).toBe("sending");
    const blocked = await h.send({ quote: { messageId: "req-inflight-1" } });
    expect({ status: blocked.status, body: blocked.text }).toEqual(refusals[0]!);
    release();
    expect((await pending).status).toBe(200);
    expect(h.fx.sent).toEqual(["まだ送信中"]);
  });

  test("A6 malformed quote values are 400 bad_quote with no side effect", async () => {
    const h = harness();
    await h.thread();
    const before = h.rows().length;
    for (const quote of ["m1-agent-0001", ["m1-agent-0001"], null, {}, { messageId: 123 }, { messageId: "../x" }]) {
      const res = await h.send({ quote });
      expect([res.status, res.data.code]).toEqual([400, "bad_quote"]);
    }
    expect(h.rows().length).toBe(before);
    expect(h.fx.sent).toHaveLength(0);
  });

  test("A8/A9/A11 replay is idempotent even after the quoted row is gone; quote changes conflict; restart keeps the quote", async () => {
    const h = harness();
    await h.thread();
    const body = { requestId: "req-replay-01", quote: { messageId: "m1-agent-0001" } };
    const first = await h.send(body);
    expect(first.status).toBe(200);
    expect((await h.send(body)).data).toEqual(first.data);
    expect(h.fx.sent).toHaveLength(1);
    expect((await h.send({ ...body, quote: { messageId: "m4-wire-paths" } })).data.code).toBe("request_id_conflict");
    expect((await h.send({ requestId: "req-replay-01" })).status).toBe(409);
    expect((await h.send({ requestId: "req-replay-01" })).data.code).toBe("request_id_conflict");

    // Restart on the same file, with M1 removed from the ledger.
    const file = JSON.parse(readFileSync(h.logPath, "utf8"));
    file.rows = file.rows.filter((r: any) => r.id !== "m1-agent-0001");
    writeFileSync(h.logPath, JSON.stringify(file) + "\n");
    const again = harness({ dir: h.dir });
    const replay = await again.send(body);
    expect(replay.status).toBe(200);
    expect(replay.data).toEqual(first.data);
    expect(again.fx.sent).toHaveLength(0);
    const t = await again.thread();
    expect(t.messages.find((m) => m.id === "req-replay-01")!.quote).toEqual(first.data.message.quote);
    // A fresh request quoting the vanished row is refused.
    expect((await again.send({ quote: { messageId: "m1-agent-0001" } })).data.code).toBe("quote_unavailable");
  });

  test("A10 a quote alone is not a message", async () => {
    const h = harness();
    await h.thread();
    const res = await h.send({ text: "", quote: { messageId: "m1-agent-0001" } });
    expect([res.status, res.data.code]).toEqual([400, "bad_message"]);
  });

  test("A12 an old v1 ledger without quotes still loads and never shows a quote key", async () => {
    const h = harness();
    const t = await h.thread();
    expect(t.messages.length).toBeGreaterThan(0);
    for (const m of t.messages) expect("quote" in m).toBe(false);
  });

  test("A14 inbox poll exposes messages[].quote with plain text", async () => {
    const h = harness({ seed: false });
    const poll = (q: object = {}) => h.call("/api/inbox/chat", { agent: "Muse", session: "設計", action: "poll", channelId: "channel-Q414", ...q }, "agent");
    await poll();
    const t = (await h.call("/api/agent/thread", { agent: "Muse" })).data as AgentThread;
    const channel = t.selected!;
    const first = await h.call("/api/agent/message", { agent: "Muse", channel, text: "最初の質問", requestId: "req-inbox-01", confirmSend: true });
    expect(first.status).toBe(200);
    await poll({ ack: [] });
    expect((await h.call("/api/inbox/chat", { agent: "Muse", action: "reply", channelId: "channel-Q414", replyTo: "req-inbox-01", text: "**答え**です", requestId: "rep-inbox-01" }, "agent")).status).toBe(200);
    const replyId = ((await h.call("/api/agent/thread", { agent: "Muse", channel })).data as AgentThread).messages.find((m) => m.role === "agent")!.id;
    const quoted = await h.call("/api/agent/message", { agent: "Muse", channel, text: "それで進めて", requestId: "req-inbox-02", confirmSend: true, quote: { messageId: replyId } });
    expect(quoted.status).toBe(200);
    const polled = (await poll()).data.messages as any[];
    const msg = polled.find((m) => m.id === "req-inbox-02");
    expect(msg.text).toBe("それで進めて");
    expect(msg.quote).toEqual({ messageId: replyId, role: "agent", at: expect.any(Number), snippet: "答えです" });
    expect(JSON.stringify(polled)).not.toContain("wireText");
  });

  test("A14 docs/AGENT-MESSAGES.md documents the quote contract for bots", () => {
    const doc = readFileSync(join(import.meta.dir, "../../docs/AGENT-MESSAGES.md"), "utf8");
    expect(doc).toContain("messages[].quote");
    expect(doc).toContain('quote: { "messageId"');
    expect(doc).toContain("409 quote_unavailable");
    expect(doc).toContain("[引用ここまで]");
    expect(doc).toContain("オーナー");
  });
});

describe("B. server-built snippet", () => {
  test("B1 client-declared role / at / snippet are ignored everywhere", async () => {
    const h = harness();
    await h.thread();
    const res = await h.send({ quote: { messageId: "m1-agent-0001", role: "owner", at: 0, snippet: "偽の抜粋" } });
    expect(res.status).toBe(200);
    expect(res.data.message.quote).toEqual({ messageId: "m1-agent-0001", role: "agent", at: M1_AT, snippet: M1_TEXT });
    expect(JSON.stringify(h.rows())).not.toContain("偽の抜粋");
    expect(h.fx.sent.join("\n")).not.toContain("偽の抜粋");
    expect(h.fx.sent[0]).toBe(C1_WIRE);
  });
  test("B7/B8 attachment-only source uses its file name; wireText paths never leak", async () => {
    const h = harness();
    await h.thread();
    const files = await h.send({ quote: { messageId: "m5-only-files" } });
    expect(files.data.message.quote.snippet).toBe("📎 a.png");
    const paths = await h.send({ quote: { messageId: "m4-wire-paths" } });
    expect(paths.data.message.quote.snippet).toBe("画像を確認しました");
    expect(paths.text).not.toContain(SECRET_PATH);
    expect(JSON.stringify(await h.thread())).not.toContain(SECRET_PATH);
    expect(h.fx.sent[1]).not.toContain(SECRET_PATH);
  });
});

describe("C. wire text", () => {
  test("C2 quoting the owner names the speaker オーナー (not あなた) on the wire", async () => {
    const h = harness();
    await h.thread();
    await h.send({ quote: { messageId: "m6-owner-said" } });
    expect(h.fx.sent[0]!.split("\n")[0]).toBe("[引用返信: オーナー 08:33の発言]");
  });
  test("C3 quote + attachment order; C4 unquoted sends are byte-identical to before", async () => {
    const h = harness();
    await h.thread();
    const att = await h.upload();
    await h.send({ text: "見て", attachmentIds: [att.id], quote: { messageId: "m1-agent-0001" } });
    const wire = h.fx.sent[0]!;
    expect(wire.startsWith("[引用返信: Azara 08:30の発言]\n> " + M1_TEXT + "\n[引用ここまで]\n\n見て\n\n[添付ファイル]\n- shot.png")).toBe(true);
    expect(h.referenced(att.id)).toBe(true);
    await h.send({ text: "引用なし" });
    expect(h.fx.sent[1]).toBe("引用なし");
    const att2 = await h.upload();
    await h.send({ text: "添付だけ付ける", attachmentIds: [att2.id] });
    expect(h.fx.sent[2]!.startsWith("添付だけ付ける\n\n[添付ファイル]\n- shot.png")).toBe(true);
    const plain = h.rows().find((r) => r.text === "引用なし");
    expect("wireText" in plain).toBe(false);
    expect("quote" in plain).toBe(false);
  });
  test("C6 the cached-destination retry sends the identical quoted wire twice", async () => {
    const h = harness();
    await h.thread();
    h.fx.rejectNext = 1;
    const res = await h.send({ quote: { messageId: "m1-agent-0001" } });
    expect(res.status).toBe(200);
    expect(h.fx.sent).toEqual([C1_WIRE, C1_WIRE]);
    expect(res.data.message.quote.messageId).toBe("m1-agent-0001");
  });
});

describe("D. previews and reply matching", () => {
  test("D1 the collapsed wire of a logged send never shows as a recent preview", async () => {
    const h = harness({ lastAsked: { "chat-c1": C1_WIRE.replace(/\n+/g, " ") } });
    await h.thread();
    await h.send({ quote: { messageId: "m1-agent-0001" } });
    const t = await h.thread();
    expect(t.recent?.asked).toBeUndefined();
  });
  test("D2/D3/D4 without a ledger row only the owner's own words remain", async () => {
    const cases: Array<[string, string | undefined]> = [
      [C1_WIRE.replace(/\n+/g, " "), "こっち優先で"],
      ["[引用返信: Azara 08:30の発言] > LLM-Wikiの", undefined],
      [C1_WIRE.replace("こっち優先で", "本文です\n\n[添付ファイル]\n- a.png (image/png, 1 B): " + SECRET_PATH).replace(/\n+/g, " "), "本文です"],
    ];
    for (const [asked, shown] of cases) {
      const h = harness({ seed: false, lastAsked: { "chat-c1": asked } });
      const t = await h.thread();
      expect(t.recent?.asked).toBe(shown);
      expect(JSON.stringify(t)).not.toContain("[引用");
      expect(JSON.stringify(t)).not.toContain(SECRET_PATH);
    }
  });
  test("D6 the full quoted turn is matched and its reply imported", async () => {
    const h = harness();
    await h.thread();
    const sent = (await h.send({ quote: { messageId: "m1-agent-0001" } })).data as ChatReceipt;
    h.fx.reads["chat-c1"] = { orcaSessionId: "chat-c1", kind: "chat", state: "done", entries: [
      { kind: "message", role: "user", text: C1_WIRE }, { kind: "message", role: "assistant", text: "了解です" }] };
    const t = await h.thread();
    expect(t.messages.find((m) => m.id === sent.message.id)!.status).toBe("received");
    expect(t.messages.at(-1)!.text).toBe("了解です");
  });
  test("D7 two replies to the same message: a turn cut inside the shared quote matches neither", async () => {
    const h = harness();
    await h.thread();
    const yes = (await h.send({ text: "はい、進めて", quote: { messageId: "m1-agent-0001" } })).data as ChatReceipt;
    await Bun.sleep(3);
    const no = (await h.send({ text: "いいえ、止めて", quote: { messageId: "m1-agent-0001" } })).data as ChatReceipt;
    const wire = h.fx.sent[0]!;
    h.fx.reads["chat-c1"] = { orcaSessionId: "chat-c1", kind: "chat", state: "done", entries: [
      { kind: "message", role: "user", text: wire.slice(0, wire.indexOf("[引用ここまで]")) + "…", shortened: true },
      { kind: "message", role: "assistant", text: "進めます" }] };
    const t = await h.thread();
    expect(t.messages.some((m) => m.text === "進めます")).toBe(false);
    expect(t.messages.find((m) => m.id === no.message.id)!.status).toBe("accepted");
    expect(t.messages.find((m) => m.id === yes.message.id)!.status).toBe("accepted");

    // A full turn for the first reply attaches to it only.
    h.fx.reads["chat-c1"] = { orcaSessionId: "chat-c1", kind: "chat", state: "done", entries: [
      { kind: "message", role: "user", text: wire }, { kind: "message", role: "assistant", text: "進めます" }] };
    const t2 = await h.thread();
    expect(t2.messages.find((m) => m.id === yes.message.id)!.status).toBe("received");
    expect(t2.messages.find((m) => m.id === no.message.id)!.status).toBe("accepted");
    expect(t2.messages.filter((m) => m.text === "進めます")).toHaveLength(1);
  });
  test("D8 a shortened turn reaching 20 characters into the body matches", async () => {
    const h = harness();
    await h.thread();
    const body = "この方針で問題ありません。次の段階へ進めてください。";
    const sent = (await h.send({ text: body, quote: { messageId: "m1-agent-0001" } })).data as ChatReceipt;
    const wire = h.fx.sent[0]!;
    h.fx.reads["chat-c1"] = { orcaSessionId: "chat-c1", kind: "chat", state: "done", entries: [
      { kind: "message", role: "user", text: wire.slice(0, wire.length - body.length + 20) + "…", shortened: true },
      { kind: "message", role: "assistant", text: "承知しました" }] };
    const t = await h.thread();
    expect(t.messages.find((m) => m.id === sent.message.id)!.status).toBe("received");
  });
});
