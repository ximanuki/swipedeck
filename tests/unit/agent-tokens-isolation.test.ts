// #421 U7: per-agent token isolation on the routes added by PR #41-#49 (zero-token options, metrics,
// server-side actions, wider attachments, ?download=1), plus attachment laundering through chat replies
// and agent-name aliasing (Unicode compatibility forms, case mapping, decomposed kana).

import { afterEach, describe, expect, test } from "bun:test";
import { DOWNLOAD_LENGTH_HEADER } from "../../src/shared/media-download";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentTokenStore } from "../../src/server/agent-tokens";
import { ChatAttachmentStore } from "../../src/server/chat-attachments";
import { createApp } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy, CSRF_HEADER, TOKEN_DEPRECATED_HEADER } from "../../src/server/security";

const HOST = "127.0.0.1:4177";
const ORIGIN = `http://${HOST}`;
const CSRF = "u7-iso-csrf-".padEnd(44, "c");
const LEGACY = "u7-iso-legacy-".padEnd(44, "l");
const OPTIONS = [{ label: "Yes" }, { label: "No" }];

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

type Json = Record<string, any>;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "sd-u7-iso-"));
  const orcaCalls: string[][] = [];
  const ghCalls: string[][] = [];
  const app = createApp({
    providers: "inbox",
    liveEnabled: true,
    demoMode: false,
    token: CSRF,
    inboxToken: LEGACY,
    inboxStorePath: join(dir, "inbox.json"),
    historyStorePath: join(dir, "history.json"),
    lexiconPath: join(dir, "lexicon.md"),
    railPrefsPath: null,
    questionGatePath: null,
    questionGateEnabled: false,
    notifySettingsPath: null,
    agentActivityPath: null,
    metricsPath: null,
    agentTokensPath: join(dir, "agent-tokens.json"),
    agentTokensEnv: {},
    chatAttachmentsDir: join(dir, "chat-attachments"),
    allowedHosts: buildAllowedHosts(""),
    mediaPolicy: buildMediaPolicy({ roots: [dir] }),
    actionRunners: {
      orca: async (args) => (orcaCalls.push([...args]), { code: 0, stdout: "{}", stderr: "", timedOut: false }),
      gh: async (args) => (ghCalls.push([...args]), { code: 0, stdout: "{}", stderr: "", timedOut: false }),
    },
    log: () => {},
  });
  cleanups.push(() => {
    app.inbox?.dispose();
    app.inboxChats?.dispose();
    app.agentTokens.dispose();
    rmSync(dir, { recursive: true, force: true });
  });

  const call = async (token: string | null, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => {
    const form = body instanceof FormData;
    const res = await app.fetch(
      new Request(`${ORIGIN}${path}`, {
        method,
        headers: {
          host: HOST,
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined && !form ? { "content-type": "application/json" } : {}),
          ...extra,
        },
        ...(body !== undefined ? { body: form ? body : JSON.stringify(body) } : {}),
      }),
    );
    const text = method === "HEAD" ? "" : await res.text();
    let json: Json = {};
    try {
      json = JSON.parse(text);
    } catch {
      /* binary / text attachment */
    }
    return { status: res.status, headers: res.headers, text, json };
  };
  const browser = (method: string, path: string, body?: unknown) => call(null, method, path, body, { origin: ORIGIN, [CSRF_HEADER]: CSRF });
  const file = (content: string, name = "note.txt") => {
    const form = new FormData();
    form.set("file", new File([content], name, { type: "text/plain" }));
    return form;
  };
  const ask = async (token: string, body: Json = {}): Promise<Json> => {
    const r = await call(token, "POST", "/api/inbox/asks", { title: "T", question: "Q?", options: OPTIONS, ...body });
    expect(r.status).toBe(201);
    return r.json.ask;
  };
  const answer = (a: Json, extra: Json = {}) =>
    browser("POST", "/api/decide", { cardId: a.cardId, botName: a.agent, itemNumber: a.itemNumber, direction: "right", mode: "live", confirmLive: true, ...extra });
  const mcp = async (token: string, name: string, args: Json) => {
    const r = await call(token, "POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    return r.json;
  };
  /** The agent polls so its channel exists, the owner writes to it, the agent polls the message. */
  const converse = async (token: string, agent: string, attachmentIds: string[] = []) => {
    const channelId = "channel-0001";
    expect((await call(token, "POST", "/api/inbox/chat", { action: "poll", agent, channelId })).status).toBe(200);
    const thread = await browser("POST", "/api/agent/thread", { agent });
    const channel = thread.json.channels.find((c: Json) => c.source === "inbox").key;
    const sent = await browser("POST", "/api/agent/message", { confirmSend: true, agent, channel, requestId: `owner-${crypto.randomUUID()}`, text: "hello", attachmentIds });
    expect(sent.status).toBe(200);
    const polled = await call(token, "POST", "/api/inbox/chat", { action: "poll", agent, channelId });
    return { channelId, message: polled.json.messages.at(-1) as Json };
  };
  return { app, dir, call, browser, file, ask, answer, mcp, converse, orcaCalls, ghCalls };
}

describe("routes added by PR #41-#49 stay inside the authenticated agent", () => {
  test("GET /api/inbox/metrics is bound to the token's own agent and never lists another agent", async () => {
    const t = setup();
    const forge = t.app.agentTokens.create({ agent: "Forge" }).token;
    const atlas = t.app.agentTokens.create({ agent: "Atlas" }).token;
    await t.ask(forge);
    for (let i = 0; i < 3; i++) await t.ask(atlas, { title: `Atlas ${i}` });

    const own = await t.call(forge, "GET", "/api/inbox/metrics?window=all");
    expect(own.status).toBe(200);
    expect(own.json.agent).toBe("Forge");
    expect(own.json.counts.created).toBe(1);
    expect(Object.keys(own.json.byAgent)).toEqual(["Forge"]);
    expect(own.text).not.toContain("Atlas");
    expect((await t.call(forge, "GET", "/api/inbox/metrics?window=all&agent=forge")).json.counts.created).toBe(1);

    const cross = await t.call(forge, "GET", "/api/inbox/metrics?window=all&agent=Atlas");
    expect(cross.status).toBe(403);
    expect(cross.json.code).toBe("agent_mismatch");

    const noHealth = t.app.agentTokens.create({ agent: "Forge", scopes: ["asks"] }).token;
    const denied = await t.call(noHealth, "GET", "/api/inbox/metrics");
    expect(denied.status).toBe(403);
    expect(denied.json.code).toBe("insufficient_scope");

    const legacy = await t.call(LEGACY, "GET", "/api/inbox/metrics?window=all");
    expect(Object.keys(legacy.json.byAgent).sort()).toEqual(["Atlas", "Forge"]);
  });

  test("every inbox route needs its scope, and a route nobody classified is closed to per-agent tokens", async () => {
    const t = setup();
    const clarifyOnly = t.app.agentTokens.create({ agent: "Forge", scopes: ["clarify"] }).token;
    const a = await t.ask(LEGACY, { agent: "Forge" });
    for (const [method, path, body] of [
      ["GET", "/api/inbox/health"],
      ["GET", "/api/inbox/metrics"],
      ["POST", "/api/inbox/chat", { action: "poll", channelId: "channel-0001" }],
      ["POST", "/api/inbox/attachment", t.file("x")],
      ["GET", `/api/inbox/attachments/${"0".repeat(32)}`],
      ["GET", "/api/inbox/asks"],
      ["POST", "/api/inbox/asks", { question: "Q?", options: OPTIONS }],
      ["GET", `/api/inbox/asks/${a.id}`],
      ["GET", `/api/inbox/asks/${a.id}/wait?timeoutMs=1`],
      ["DELETE", `/api/inbox/asks/${a.id}`],
      ["GET", "/api/inbox/lexicon"],
      ["POST", "/api/inbox/lexicon", { word: "OIDC", note: "a sign-in standard" }],
      ["PATCH", "/api/inbox/lexicon", { word: "OIDC", note: "a sign-in standard" }],
      ["GET", "/api/inbox/lexicon/sync-status"],
    ] as Array<[string, string, unknown?]>) {
      const r = await t.call(clarifyOnly, method, path, body);
      expect([path, r.status, r.json.code]).toEqual([path, 403, "insufficient_scope"]);
    }
    expect((await t.call(clarifyOnly, "GET", "/api/inbox/clarify-events")).status).toBe(200);
    expect((await t.call(clarifyOnly, "GET", "/api/inbox/some-future-route")).status).toBe(404);
  });

  test("view= / fields= / includeListText projections and read-back stamps cannot cross agents", async () => {
    const t = setup();
    const forge = t.app.agentTokens.create({ agent: "Forge" }).token;
    const atlas = t.app.agentTokens.create({ agent: "Atlas" }).token;
    const mine = await t.ask(forge, { title: "Forge card" });
    const theirs = await t.ask(atlas, { title: "Atlas private card", options: [{ label: "Atlas secret", wake: "none", onSelect: "done" }, { label: "No" }] });
    expect((await t.answer(theirs)).status).toBe(200);
    expect((await t.answer(mine)).status).toBe(200);

    for (const query of ["view=minimal", "view=full", "fields=id,answers,summary,answerSummary,handling", "includeListText=1"]) {
      const list = await t.call(forge, "GET", `/api/inbox/asks?status=all&${query}`);
      expect(list.status).toBe(200);
      expect(list.json.asks.map((x: Json) => x.id)).toEqual([mine.id]);
      expect(list.text).not.toContain("Atlas");
      for (const path of [`/api/inbox/asks/${theirs.id}?${query}`, `/api/inbox/asks/${theirs.id}/wait?timeoutMs=1&${query}`]) {
        const r = await t.call(forge, "GET", path);
        expect([r.status, r.json.code]).toEqual([403, "agent_mismatch"]);
        expect(r.text).not.toContain("Atlas secret");
      }
    }
    // Forge's reads never marked the Atlas answer as read; a bare list by Atlas itself does.
    expect(t.app.inbox!.get(theirs.id)!.resolution!.readBackAt ?? null).toBeNull();
    expect(typeof t.app.inbox!.get(mine.id)!.resolution!.readBackAt).toBe("number");
    expect((await t.call(atlas, "GET", "/api/inbox/asks?status=answered")).status).toBe(200);
    expect(typeof t.app.inbox!.get(theirs.id)!.resolution!.readBackAt).toBe("number");

    const viaMcp = await t.mcp(forge, "get_answer", { askId: theirs.id, view: "minimal", waitSeconds: 0 });
    expect(viaMcp.result.isError).toBe(true);
    expect(JSON.stringify(viaMcp)).not.toContain("Atlas secret");
    expect(JSON.stringify(await t.mcp(forge, "list_asks", { status: "all", view: "minimal" }))).not.toContain("Atlas");
  });

  test("an option action is only proposed: a per-agent token cannot settle a card or run an action itself", async () => {
    const t = setup();
    const forge = t.app.agentTokens.create({ agent: "Forge" }).token;
    const atlas = t.app.agentTokens.create({ agent: "Atlas" }).token;
    const card = await t.ask(atlas, { options: [{ label: "Close", action: { id: "item_done", itemId: 7, expectedVersion: 2 } }, { label: "Keep" }] });
    const decision = { cardId: card.cardId, botName: "Atlas", itemNumber: card.itemNumber, direction: "right", mode: "live", confirmLive: true };
    for (const token of [forge, atlas]) {
      for (const [path, body] of [
        ["/api/decide", decision],
        ["/api/comment", { ...decision, text: "x", chips: [] }],
        ["/api/clarify", { ...decision, reason: "unknown_terms", unknownTerms: [] }],
      ] as const) {
        // Even with a same-origin browser look, the bearer is no substitute for the session token.
        const r = await t.call(token, "POST", path, body, { origin: ORIGIN });
        expect([path, r.status, r.json.code]).toEqual([path, 403, "csrf"]);
      }
    }
    expect(t.app.inbox!.get(card.id)!.status).toBe("pending");
    expect(t.orcaCalls).toEqual([]);
    expect(t.ghCalls).toEqual([]);
    const spoof = await t.call(forge, "POST", "/api/inbox/asks", { agent: "Atlas", question: "Q?", options: [{ label: "Close", action: { id: "item_done", itemId: 7, expectedVersion: 2 } }, { label: "No" }] });
    expect([spoof.status, spoof.json.code]).toEqual([403, "agent_mismatch"]);
  });

  test("a lexicon word added with a per-agent token is attributed to that agent", async () => {
    const t = setup();
    const forge = t.app.agentTokens.create({ agent: "Forge" }).token;
    const add = async (word: string, source?: string) => {
      const r = await t.call(forge, "POST", "/api/inbox/lexicon", { word, note: "a plain explanation", ...(source !== undefined ? { source } : {}) });
      expect(r.status).toBe(201);
      return r.json.entry.source;
    };
    expect(await add("Alpha")).toBe("Forge");
    expect(await add("Bravo", "Forge#12")).toBe("Forge#12");
    expect(await add("Charlie", "Atlas#93")).toBe("Forge");
    expect(await add("Delta", "Atlas")).toBe("Forge");
    expect((await t.call(forge, "POST", "/api/inbox/lexicon", { word: "Echo", note: "n", source: "bad\nsource" })).status).toBe(400);
    const viaMcp = await t.mcp(forge, "add_lexicon_word", { word: "Foxtrot", note: "a plain explanation", source: "Atlas#1" });
    expect(viaMcp.result.isError).not.toBe(true);
    expect(JSON.stringify(viaMcp)).not.toContain("Atlas");
  });
});

describe("the list of all pending cards in GET /api/summary", () => {
  // The summary is the owner's screen: it asks for no token, like /api/queue. It names every pending card.
  test("a per-agent token reads nothing more there, and the ids open no card of another agent", async () => {
    const t = setup();
    const forge = t.app.agentTokens.create({ agent: "Forge" }).token;
    const atlas = t.app.agentTokens.create({ agent: "Atlas" }).token;
    const mine = await t.ask(forge, { title: "forge title" });
    const theirs: Json[] = [];
    for (let i = 0; i < 7; i++) theirs.push(await t.ask(atlas, { title: `atlas title ${i}`, question: "atlas question?" }));

    const plain = await t.call(null, "GET", "/api/summary");
    const withToken = await t.call(forge, "GET", "/api/summary");
    expect(withToken.json.pending).toEqual(plain.json.pending);
    const others: string[] = withToken.json.pending.cards.filter((c: Json) => c.bot === "Atlas").map((c: Json) => c.id);
    expect(others.toSorted()).toEqual(theirs.map((a) => a.cardId).toSorted());

    // Each path works with the caller's own card, so a refusal below is about whose card it is.
    expect((await t.call(forge, "GET", `/api/inbox/asks/${mine.id}`)).status).toBe(200);
    for (const other of theirs) {
      for (const id of [other.id, encodeURIComponent(other.cardId)]) {
        const tries: Array<[string, string]> = [
          ["GET", `/api/inbox/asks/${id}`],
          ["GET", `/api/inbox/asks/${id}/wait?timeoutMs=1`],
          ["DELETE", `/api/inbox/asks/${id}`],
        ];
        for (const [method, path] of tries) {
          const r = await t.call(forge, method, path);
          expect([method, path, r.status >= 400 && r.status < 500]).toEqual([method, path, true]);
          expect(r.text).not.toContain("atlas title");
          expect(r.text).not.toContain("atlas question");
        }
      }
      // The owner's own actions refuse a request that carries only an agent's token.
      const decide = { cardId: other.cardId, botName: "Atlas", itemNumber: other.itemNumber, direction: "right", mode: "live", confirmLive: true };
      expect((await t.call(forge, "POST", "/api/decide", decide)).status).toBe(403);
      expect((await t.call(atlas, "GET", `/api/inbox/asks/${other.id}`)).json.ask.status).toBe("pending");
    }
    const listed = await t.call(forge, "GET", "/api/inbox/asks");
    expect(listed.text).toContain("forge title");
    expect(listed.text).not.toContain("atlas");
  });
});

describe("attachments", () => {
  test("the browser attachment urls honour ownership, download=1 and the shared-key switch", async () => {
    const t = setup();
    const forgeRec = t.app.agentTokens.create({ agent: "Forge" });
    const forge = forgeRec.token;
    const atlas = t.app.agentTokens.create({ agent: "Atlas" }).token;
    const up = await t.call(forge, "POST", "/api/inbox/attachment", t.file("forge only"));
    const id = up.json.attachment.id as string;
    // The url an agent is given on upload and in polled owner messages works with its own token.
    expect(up.json.attachment.url).toBe(`/api/agent/attachment/${id}`);

    for (const base of ["/api/agent/attachment", "/api/comment/attachment", "/api/inbox/attachments"]) {
      for (const suffix of ["", "?download=1"]) {
        for (const method of ["GET", "HEAD"]) {
          const own = await t.call(forge, method, `${base}/${id}${suffix}`);
          expect([base, own.status]).toEqual([base, 200]);
          expect([base, own.headers.get(DOWNLOAD_LENGTH_HEADER)]).toEqual([base, suffix ? String("forge only".length) : null]);
          const other = await t.call(atlas, method, `${base}/${id}${suffix}`);
          expect([base, other.status]).toEqual([base, 403]);
          expect(other.text).not.toContain("forge only");
          expect([base, other.headers.get(DOWNLOAD_LENGTH_HEADER)]).toEqual([base, null]); // not even its size
        }
      }
    }
    for (const base of ["/api/agent/attachment", "/api/comment/attachment"]) {
      expect((await t.call(atlas, "GET", `${base}/${id}/pdf`)).status).toBe(403);
      expect((await t.call(atlas, "GET", `${base}/${id}/pdf/page/1`)).status).toBe(403);
      expect((await t.call(atlas, "GET", `${base}/${"0".repeat(32)}`)).status).toBe(404);
      expect((await t.call(LEGACY, "GET", `${base}/${id}`)).status).toBe(200);
    }
    const lexiconOnly = t.app.agentTokens.create({ agent: "Forge", scopes: ["lexicon"] }).token;
    expect((await t.call(lexiconOnly, "GET", `/api/agent/attachment/${id}`)).json.code).toBe("insufficient_scope");

    t.app.agentTokens.rotate(forgeRec.record.id, { graceHours: 24 });
    const grace = await t.call(forge, "GET", `/api/agent/attachment/${id}`);
    expect([grace.status, grace.headers.get(TOKEN_DEPRECATED_HEADER)]).toEqual([200, "grace"]);
    t.app.agentTokens.revoke(forgeRec.record.id);

    t.app.agentTokens.updatePolicy({ allowLegacyShared: false });
    for (const base of ["/api/agent/attachment", "/api/comment/attachment", "/api/inbox/attachments"]) {
      expect([base, (await t.call(LEGACY, "GET", `${base}/${id}`)).status]).toEqual([base, 401]);
      expect([base, (await t.call(forge, "GET", `${base}/${id}`)).status]).toEqual([base, 401]);
    }
    // The owner's own browser is unaffected.
    expect((await t.browser("GET", `/api/agent/attachment/${id}`)).status).toBe(200);
  });

  test("files the owner attached to a comment, a per-question comment or a chat message reach only that agent", async () => {
    const t = setup();
    const forge = t.app.agentTokens.create({ agent: "Forge" }).token;
    const atlas = t.app.agentTokens.create({ agent: "Atlas" }).token;
    const upload = async (path: string, text: string) => (await t.browser("POST", path, t.file(text))).json.attachment.id as string;

    const commentId = await upload("/api/comment/attachment", "comment file");
    const a1 = await t.ask(forge);
    const c = await t.browser("POST", "/api/comment", { cardId: a1.cardId, botName: "Forge", itemNumber: a1.itemNumber, text: "see file", chips: [], mode: "live", confirmLive: true, attachmentIds: [commentId] });
    expect(c.status).toBe(200);

    const clarifyId = await upload("/api/comment/attachment", "clarification file");
    const ask = await t.ask(forge);
    const clarify = await t.browser("POST", "/api/clarify", { cardId: ask.cardId, botName: "Forge", itemNumber: ask.itemNumber,
      mode: "live", confirmLive: true, reason: "visual", attachmentIds: [clarifyId] });
    expect(clarify.status).toBe(200);

    const stepId = await upload("/api/comment/attachment", "per-question file");
    const a2 = await t.ask(forge, { question: undefined, options: undefined, questions: [{ prompt: "One?", options: OPTIONS }, { prompt: "Two?", options: OPTIONS }] });
    const d = await t.answer(a2, { direction: undefined, answers: [{ q: 0, comment: "like this", attachmentIds: [stepId] }, { q: 1, dir: "right" }] });
    expect([d.status, d.json.error]).toEqual([200, undefined]);

    const chatId = await upload("/api/agent/attachment", "chat file");
    const { message } = await t.converse(forge, "Forge", [chatId]);
    expect(message.attachments.map((x: Json) => x.id)).toEqual([chatId]);

    for (const id of [commentId, clarifyId, stepId, chatId]) {
      expect((await t.call(forge, "GET", `/api/inbox/attachments/${id}`)).status).toBe(200);
      const other = await t.call(atlas, "GET", `/api/inbox/attachments/${id}`);
      expect([other.status, other.json.code]).toEqual([403, "agent_mismatch"]);
    }
    // Uploaded but never sent to anyone: no agent may read it.
    const draft = await upload("/api/comment/attachment", "owner draft");
    expect((await t.call(forge, "GET", `/api/inbox/attachments/${draft}`)).status).toBe(403);
  });

  test("replying with someone else's attachment id is refused and grants nothing", async () => {
    const t = setup();
    const forge = t.app.agentTokens.create({ agent: "Forge" }).token;
    const atlas = t.app.agentTokens.create({ agent: "Atlas" }).token;
    const own = (await t.call(forge, "POST", "/api/inbox/attachment", t.file("mine"))).json.attachment.id as string;
    const victims = {
      "another agent's token upload": (await t.call(atlas, "POST", "/api/inbox/attachment", t.file("atlas secret"))).json.attachment.id,
      "a shared-key agent's upload": (await t.call(LEGACY, "POST", "/api/inbox/attachment", t.file("shared secret"))).json.attachment.id,
      "the owner's unsent upload": (await t.browser("POST", "/api/agent/attachment", t.file("owner secret"))).json.attachment.id,
    } as Record<string, string>;
    const { channelId, message } = await t.converse(forge, "Forge");

    const readable: Record<string, number> = {};
    const replied: Record<string, number> = {};
    for (const [what, id] of Object.entries(victims)) {
      expect((await t.call(forge, "GET", `/api/inbox/attachments/${id}`)).status).toBe(403);
      const r = await t.call(forge, "POST", "/api/inbox/chat", { action: "reply", channelId, replyTo: message.id, requestId: `reply-${id}`, text: "take", attachmentIds: [own, id] });
      replied[what] = r.status;
      readable[what] = (await t.call(forge, "GET", `/api/inbox/attachments/${id}`)).status;
    }
    const all403 = Object.fromEntries(Object.keys(victims).map((k) => [k, 403]));
    expect(readable).toEqual(all403);
    expect(replied).toEqual(all403);
    const thread = await t.browser("POST", "/api/agent/thread", { agent: "Forge" });
    for (const id of Object.values(victims)) expect(thread.text).not.toContain(id);

    const ok = await t.call(forge, "POST", "/api/inbox/chat", { action: "reply", channelId, replyTo: message.id, requestId: "reply-own-file", text: "done", attachmentIds: [own] });
    expect(ok.status).toBe(200);
  });
});

describe("agent names that only look different, or only look the same", () => {
  // name on the token, spelling sent by the caller
  const ALIASES: Array<[string, string, string]> = [
    ["Kelvin sign", "Kimi", "\u212Aimi"],
    ["full width", "Kimi", "\uFF2B\uFF49\uFF4D\uFF49"],
    ["decomposed dakuten", "ガイド", "カ\u3099イト\u3099"],
    ["half-width kana", "ガイド", "ｶﾞｲﾄﾞ"],
    ["case and spacing", "Ops Bot", "  ops   BOT "],
    ["dotted capital I", "\u0130zmir", "\u0130ZMIR"],
  ];
  for (const [what, name, spelling] of ALIASES) {
    test(`${what}: resolves to the token's own identity and shows the token's name`, async () => {
      const t = setup();
      const token = t.app.agentTokens.create({ agent: name }).token;
      const a = await t.ask(token, { agent: spelling });
      expect(a.agent).toBe(name);
      expect((await t.call(token, "GET", `/api/inbox/asks?agent=${encodeURIComponent(spelling)}`)).json.asks.map((x: Json) => x.id)).toEqual([a.id]);
      expect((await t.call(token, "GET", `/api/inbox/metrics?agent=${encodeURIComponent(spelling)}`)).json.counts.created).toBe(1);
      expect((await t.call(token, "POST", "/api/inbox/chat", { action: "poll", agent: spelling, channelId: "channel-0001" })).status).toBe(200);
      const health = await t.call(token, "GET", "/api/inbox/health");
      expect([health.json.inboxPending, health.json.agents.map((x: Json) => x.agent)]).toEqual([1, [name]]);
      expect(Object.keys((await t.call(LEGACY, "GET", "/api/inbox/metrics")).json.byAgent)).toEqual([name]);
    });

    test(`${what}: a card a shared-key caller filed under the other spelling has one owner on every route`, async () => {
      const t = setup();
      const owner = t.app.agentTokens.create({ agent: name }).token;
      const stranger = t.app.agentTokens.create({ agent: "Stranger" }).token;
      const a = await t.ask(LEGACY, { agent: spelling });
      // No split brain: what the list shows, the id route, the count and the metrics all agree.
      const seen = {
        list: (await t.call(owner, "GET", "/api/inbox/asks")).json.asks.length,
        byId: (await t.call(owner, "GET", `/api/inbox/asks/${a.id}`)).status,
        pending: (await t.call(owner, "GET", "/api/inbox/health")).json.inboxPending,
        metrics: (await t.call(owner, "GET", "/api/inbox/metrics")).json.counts.created,
        chat: (await t.call(owner, "POST", "/api/inbox/chat", { action: "poll", channelId: "channel-0001", askId: a.id })).status,
      };
      expect(seen).toEqual({ list: 1, byId: 200, pending: 1, metrics: 1, chat: 200 });
      expect((await t.call(stranger, "GET", `/api/inbox/asks/${a.id}`)).status).toBe(403);
    });
  }

  test("a token issued under a disguised spelling is stored and shown in its plain form", () => {
    const store = new AgentTokenStore({ path: null, env: {} });
    expect(store.create({ agent: "\u212Aimi" }).record.agent).toBe("Kimi");
    expect(store.create({ agent: "カ\u3099イト\u3099" }).record.agent).toBe("ガイド");
  });

  test("names that merely resemble each other stay separate identities", async () => {
    const t = setup();
    const latin = t.app.agentTokens.create({ agent: "Kimi" }).token;
    for (const other of ["\u041Aimi" /* Cyrillic Ka */, "K\u0131m\u0131" /* dotless i */, "カイト", "Kimi2"]) {
      const token = t.app.agentTokens.create({ agent: other }).token;
      const a = await t.ask(token);
      expect((await t.call(latin, "GET", `/api/inbox/asks/${a.id}`)).status).toBe(403);
      expect((await t.call(latin, "POST", "/api/inbox/asks", { agent: other, question: "Q?", options: OPTIONS })).json.code).toBe("agent_mismatch");
    }
    const izmir = t.app.agentTokens.create({ agent: "\u0130zmir" }).token;
    expect((await t.call(izmir, "POST", "/api/inbox/asks", { agent: "izmir", question: "Q?", options: OPTIONS })).json.code).toBe("agent_mismatch");
  });

  test("a decomposed name on the shared key is not cut down to a different agent's name", async () => {
    const t = setup();
    const ka = t.app.agentTokens.create({ agent: "カ" }).token;
    const a = await t.ask(LEGACY, { agent: "カ\u3099" });
    expect(a.agent).toBe("ガ");
    expect((await t.call(ka, "GET", `/api/inbox/asks/${a.id}`)).status).toBe(403);
  });

  test("the longest names keep their attachments and tokens across a restart", () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-u7-long-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const name = "\u0130".repeat(64);
    const path = join(dir, "agent-tokens.json");
    const issued = new AgentTokenStore({ path, env: {} }).create({ agent: name });
    const reloaded = new AgentTokenStore({ path, env: {} });
    expect(reloaded.corrupt).toBe(false);
    const agentKey = reloaded.verify(issued.token)!.agentKey;
    const files = join(dir, "files");
    const saved = new ChatAttachmentStore({ dir: files }).save({ fileName: "a.txt", declaredMime: "text/plain", bytes: new TextEncoder().encode("x"), ownerAgentKey: agentKey });
    expect(JSON.parse(readFileSync(join(files, "index.json"), "utf8")).items[0].ownerAgentKey).toBe(agentKey);
    expect(new ChatAttachmentStore({ dir: files }).resolve(saved.id)?.ownerAgentKey).toBe(agentKey);
  });
});
