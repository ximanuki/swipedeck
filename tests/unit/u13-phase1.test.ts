// Item #489 — U13 Phase 1 token-saving, zero-secret metrics & L2/L3 R1 regression tests:
//   - U13-4a: HTTP Inbox projection (`?view=minimal|standard|full`, `?fields=...`), Cache-Control: no-store, top-level status
//   - U13-4b: MCP triple-duplication elimination (default, standard < full, minimal), fields without status on pending/answered
//   - U13-4c: Orca `clearDirective()` 1-line compression + no unnecessary `orca orchestration reply`
//   - U13-2:  Inbox `wake: "none"` / `onSelect: "done"` (`handling`, `onSelect`, `readBackAt`, safety guards),
//             Orca honest `action_required` + `wakeTriggered: true` + `watchAgent` active, ASCII `/` directive stripping
//   - U13-1:  `metrics-events.jsonl` (0600 tighten on load, size rotation, zero secrets, SWIPEDECK_METRICS_PATH env + fallback,
//             cancel_ask excluded from recordOnly.total, unfiltered list_asks scoping, byAgent clamp)
//   - Persistence: GenericInbox.load() strips invalid handling/onSelect/readBackAt; HistoryStore.findByRequestId() keeps handling

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildQuestionCard, parsePlainOption, stripControlDirectives } from "../../src/server/ask";
import { clearDirective, formatAnswerMessage } from "../../src/server/orca-adapter";
import { createApp } from "../../src/server/index";
import { GenericInbox } from "../../src/server/inbox";
import { HistoryStore } from "../../src/server/history";
import { MetricsStore } from "../../src/server/metrics";
import { BotAvatars } from "../../src/server/bot-avatars";
import { buildMediaPolicy } from "../../src/server/security";
import type { HistoryResponse } from "../../src/shared/types";

const TOKEN = "u13-phase1-test-inbox-token-0123456789abcdef";

function makeTmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeApp(opts: {
  dir?: string;
  runner?: NonNullable<Parameters<typeof createApp>[0]>["runner"];
  metricsPath?: string | null;
  metricsNow?: () => number;
  inboxStorePath?: string | null;
  chatAnswerWatch?: NonNullable<Parameters<typeof createApp>[0]>["chatAnswerWatch"];
} = {}) {
  const dir = opts.dir ?? makeTmpDir("swipedeck-u13-");
  const app = createApp({
    providers: opts.runner ? "all" : "inbox",
    runner: opts.runner,
    inboxToken: TOKEN,
    inboxStorePath: opts.inboxStorePath !== undefined ? opts.inboxStorePath : join(dir, "inbox.json"),
    historyStorePath: join(dir, "history.json"),
    metricsPath: opts.metricsPath !== undefined ? opts.metricsPath : join(dir, "metrics-events.jsonl"),
    metricsNow: opts.metricsNow,
    questionGateEnabled: false,
    lexiconPath: join(dir, "lexicon.md"),
    railPrefsPath: null,
    notifySettingsPath: null,
    agentActivityPath: null,
    chatReadStatePath: null,
    inboxChannelsPath: null,
    chatAttachmentsDir: null,
    historyMediaDir: null,
    botReplyAttachmentsStorePath: null,
    botAvatars: new BotAvatars({ botsDir: dir, assetsDir: dir }),
    mediaPolicy: buildMediaPolicy({ roots: [dir] }),
    chatAnswerWatch: opts.chatAnswerWatch,
    log: () => {},
  });
  return { app, dir };
}

async function inboxReq(
  app: ReturnType<typeof createApp>,
  method: string,
  path: string,
  body?: unknown,
  auth: string | null = `Bearer ${TOKEN}`,
) {
  const headers: Record<string, string> = { host: "127.0.0.1:4177", accept: "application/json" };
  if (auth) headers.authorization = auth;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await app.fetch(
    new Request(`http://127.0.0.1:4177${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  );
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, bytes: Buffer.byteLength(text, "utf8"), json: JSON.parse(text) };
}

async function browserPost(app: ReturnType<typeof createApp>, path: string, body: unknown) {
  const res = await app.fetch(
    new Request(`http://127.0.0.1:4177${path}`, {
      method: "POST",
      headers: {
        host: "127.0.0.1:4177",
        origin: "http://127.0.0.1:4177",
        "x-swipedeck-token": app.token,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
  );
  const text = await res.text();
  return { status: res.status, json: JSON.parse(text) };
}

async function browserGet(app: ReturnType<typeof createApp>, path: string) {
  const res = await app.fetch(
    new Request(`http://127.0.0.1:4177${path}`, {
      method: "GET",
      headers: { host: "127.0.0.1:4177", origin: "http://127.0.0.1:4177" },
    }),
  );
  return { status: res.status, json: await res.json() };
}

async function mcpCall(app: ReturnType<typeof createApp>, method: string, params?: unknown) {
  const res = await app.fetch(
    new Request("http://127.0.0.1:4177/mcp", {
      method: "POST",
      headers: {
        host: "127.0.0.1:4177",
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params !== undefined ? { params } : {}) }),
    }),
  );
  const text = await res.text();
  return { status: res.status, text, bytes: Buffer.byteLength(text, "utf8"), json: JSON.parse(text) };
}

async function checkListViews(
  app: ReturnType<typeof createApp>, session: string, id: string, status: "answered" | "comment",
  handling: string, files: Array<{ id: string; name: string }> = [],
) {
  const field = status === "answered" ? "answers" : "comment";
  const call = async (view?: string, fields?: string[]) => {
    const { json } = await mcpCall(app, "tools/call", { name: "list_asks", arguments: { session, status: "all", view, fields } });
    expect(json.result.structuredContent.asks).toHaveLength(1);
    const text = json.result.content[0].text;
    expect(text).toContain(id);
    expect(text).toContain(status);
    expect(text).toContain(handling);
    expect(text).not.toContain("(chips)");
    if (fields || view === "minimal" || view === "standard") expect(text).not.toContain("?");
    if (files.length) expect(text).toContain(`${files.length} attachment`);
    for (const file of files) {
      expect(text).toContain(file.name);
      expect(text).toContain(`/api/inbox/attachments/${file.id}`);
    }
    return json.result;
  };
  const httpBytes: number[] = [];
  const mcpBytes: number[] = [];
  const raw = app.inbox!.get(id)!;
  await call();
  for (const view of ["minimal", "standard", "full"]) {
    const http = await inboxReq(app, "GET", `/api/inbox/asks?status=all&session=${session}&view=${view}`);
    expect(http.json.asks).toHaveLength(1);
    httpBytes.push(http.bytes);
    const result = await call(view);
    mcpBytes.push(Buffer.byteLength(JSON.stringify(result)));
    const row = result.structuredContent.asks[0];
    expect(row.askId).toBe(id);
    if (view === "full") expect(row).toMatchObject(http.json.asks[0]);
    else expect(row[field]).toEqual(http.json.asks[0][field] ?? http.json.asks[0].resolution[field]);
    const selected = await call(view, [field]);
    const httpFields = await inboxReq(app, "GET", `/api/inbox/asks?status=all&session=${session}&view=${view}&fields=${field}`);
    expect(selected.structuredContent.asks).toEqual(httpFields.json.asks);
    expect(Object.keys(selected.structuredContent.asks[0])).toEqual([field]);
  }
  expect((await call(undefined, [field])).structuredContent.asks).toEqual([{ [field]: raw.resolution![field] }]);
  expect((await call(undefined, ["title"])).structuredContent.asks).toEqual([{ title: raw.title }]);
  for (const sizes of [httpBytes, mcpBytes]) {
    expect(sizes[0]!).toBeLessThan(sizes[1]!);
    expect(sizes[1]!).toBeLessThan(sizes[2]!);
  }
}

const RICH_ASK = {
  agent: "ReleaseBot",
  session: "release-v2.4",
  title: "v2.4 リリース手順とキャッシュ構成の最終確認",
  decide: "v2.4 のリリースを本日午後に実施するか、明朝の監視ウィンドウまで待つか決めてください",
  stopped: "リリースワークフローとドキュメント公開が承認待ちで止まっています",
  reassurance: "すべてのユニットテストと統合テストが緑で、ロールバック手順も検証済みです",
  context: "事前確認チェックリスト:\n- ビルド成果物のハッシュ一致を確認済み\n- ステージング環境での負荷試験も異常なし\n- 既存 API クライアントとの後方互換性を維持",
  question: "どのタイミングで v2.4 を本番リリースしますか？",
  options: [
    {
      label: "本日午後にリリースする",
      change: "利用者は本日 15:00 から新機能の省トークン射影 API を使えるようになる",
      pros: "すぐにトークン削減効果が効き始める",
      cons: "夕方対応の監視時間が約 2 時間必要になる",
      effort: "15 分",
      effect: "本番サーバーを更新してリリースノートを公開する",
      agentDoes: "タグ付けとデプロイ、疎通確認を自動で実行する",
      reversible: true,
    },
    {
      label: "明朝 09:00 まで待つ",
      change: "利用者が新機能を使えるようになるのは翌営業日の朝からになる",
      pros: "日中の長い監視枠を確保しながら安全に展開できる",
      cons: "今日のバッチ処理は旧ペイロードサイズのまま動く",
      effort: "なし",
      effect: "リリースジョブを翌朝 09:00 に予約する",
      agentDoes: "予約ジョブを設定して待機する",
      reversible: true,
    },
    {
      label: "今回は見送って再確認する",
      change: "本番環境は現行バージョンのまま変更されない",
      pros: "追加の性能実測をもう 1 回挟める",
      cons: "今週中の改善反映が遅れる",
      effort: "30 分",
      effect: "リリース候補ブランチを保留にする",
      agentDoes: "検証ログをまとめて再度確認カードを出す",
      reversible: true,
    },
  ],
  recommended: 0,
};

const cleanupDirs: string[] = [];
afterAll(() => {
  for (const d of cleanupDirs) rmSync(d, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// U13-4c: Orca clearDirective() compression
// ---------------------------------------------------------------------------

describe("U13-4c: Orca clearDirective() 1-line compression", () => {
  test("shortens clearDirective to 1 compact line with set command, chat report, and no-reply instruction", () => {
    for (const kind of ["answer", "comment", "clarify"] as const) {
      const d = clearDirective(489, "問題なし・完了にする", kind);
      expect(d.split("\n")).toHaveLength(1);
      expect(d.length).toBeLessThan(200);
      expect(d).toContain("orca bot item show 489");
      expect(d).toContain("orca bot item set 489 --expected-version <V> --status in-progress --comment '");
      expect(d).toContain("チャット1〜3行報告(NO_REPLY不可)");
      expect(d).toContain("SWIPEDECK宛orca orchestration reply不要");
    }
  });

  test("formatAnswerMessage keeps directive compact and omits it for non-Orca agents", () => {
    const dir = makeTmpDir("swipedeck-u13-dir-");
    cleanupDirs.push(dir);
    const { app } = makeApp({ dir });
    const created = app.inbox!.create(RICH_ASK);
    const card = app.inbox!.card(created.ask.id)!;
    const orcaMsg = formatAnswerMessage(card, [{ q: 0, choice: card.choices.right! }], "swipe-right", "", { audience: "orca" });
    const agentMsg = formatAnswerMessage(card, [{ q: 0, choice: card.choices.right! }], "swipe-right", "", { audience: "agent" });
    expect(orcaMsg.body).toContain("SWIPEDECK宛orca orchestration reply不要");
    expect(agentMsg.body).not.toContain("orca bot item");
    expect(agentMsg.body).not.toContain("orca orchestration reply");
  });
});

// ---------------------------------------------------------------------------
// U13-4a & U13-4b: HTTP projection, Cache-Control, MCP triple-duplication & status
// ---------------------------------------------------------------------------

describe("U13-4a & U13-4b: HTTP view/fields projection, Cache-Control & MCP wire compression", () => {
  test("HTTP GET /api/inbox/asks/:id, /wait, and /asks keep Cache-Control: no-store, top-level status, and ~90% minimal compression", async () => {
    const dir = makeTmpDir("swipedeck-u13-proj-");
    cleanupDirs.push(dir);
    const { app } = makeApp({ dir });

    const askIds: string[] = [];
    for (let i = 0; i < 10; i++) {
      const cr = await inboxReq(app, "POST", "/api/inbox/asks", { ...RICH_ASK, title: `${RICH_ASK.title} #${i + 1}` });
      expect(cr.status).toBe(201);
      const id = cr.json.id as string;
      askIds.push(id);
      const dec = await browserPost(app, "/api/decide", {
        cardId: `inbox:${id}`,
        botName: "ReleaseBot",
        itemNumber: cr.json.itemNumber,
        direction: "right",
        mode: "live",
        confirmLive: true,
      });
      expect(dec.status).toBe(200);
    }

    const targetId = askIds[0]!;
    const fullRes = await inboxReq(app, "GET", `/api/inbox/asks/${targetId}`);
    const explicitFull = await inboxReq(app, "GET", `/api/inbox/asks/${targetId}?view=full`);
    const stdRes = await inboxReq(app, "GET", `/api/inbox/asks/${targetId}?view=standard`);
    const minRes = await inboxReq(app, "GET", `/api/inbox/asks/${targetId}?view=minimal`);
    const waitRes = await inboxReq(app, "GET", `/api/inbox/asks/${targetId}/wait?timeoutMs=0&view=minimal`);
    const fieldsRes = await inboxReq(app, "GET", `/api/inbox/asks/${targetId}?fields=id,status,answers,note,handling,answeredAt`);

    expect(fullRes.status).toBe(200);
    // L3 P2-1: Cache-Control: no-store on all inbox read/wait endpoints
    expect(fullRes.headers.get("cache-control")).toBe("no-store");
    expect(minRes.headers.get("cache-control")).toBe("no-store");
    expect(waitRes.headers.get("cache-control")).toBe("no-store");
    // L3 P1-2: top-level status on GET /api/inbox/asks/:id
    expect(fullRes.json.status).toBe("answered");
    expect(explicitFull.json).toEqual(fullRes.json);

    expect(Array.isArray(fullRes.json.ask.questions)).toBe(true);
    expect(fullRes.json.ask.resolution.summary).toContain("本日午後にリリースする");

    // Standard drops bulky questions[] while keeping resolution
    expect(stdRes.json.ask.questions).toBeUndefined();
    expect(stdRes.json.ask.resolution.status).toBe("answered");
    expect(stdRes.bytes).toBeLessThan(fullRes.bytes);

    // Minimal compresses ~90%
    expect(minRes.json.ask.id).toBe(targetId);
    expect(minRes.json.ask.status).toBe("answered");
    expect(minRes.json.ask.answers).toEqual([{ q: 0, option: 0, label: "本日午後にリリースする" }]);
    expect(minRes.json.ask.note).toBeNull();
    expect(minRes.json.ask.handling).toBe("action_required");
    expect(typeof minRes.json.ask.answeredAt).toBe("number");
    expect(minRes.json.ask.questions).toBeUndefined();
    expect(minRes.json.ask.resolution).toBeUndefined();
    const singleCompression = 1 - minRes.bytes / fullRes.bytes;
    expect(singleCompression).toBeGreaterThanOrEqual(0.85);

    // Explicit fields returns strictly requested keys
    expect(Object.keys(fieldsRes.json.ask).sort()).toEqual(["answeredAt", "answers", "handling", "id", "note", "status"]);

    // List endpoint compression + Cache-Control: no-store
    const listFull = await inboxReq(app, "GET", "/api/inbox/asks?status=all&limit=20");
    const listMin = await inboxReq(app, "GET", "/api/inbox/asks?status=all&limit=20&view=minimal");
    expect(listFull.headers.get("cache-control")).toBe("no-store");
    expect(listMin.headers.get("cache-control")).toBe("no-store");
    expect(listFull.json.asks).toHaveLength(10);
    expect(listMin.json.asks).toHaveLength(10);
    expect(1 - listMin.bytes / listFull.bytes).toBeGreaterThanOrEqual(0.85);

    // Invalid view / fields return 400
    expect((await inboxReq(app, "GET", `/api/inbox/asks/${targetId}?view=bogus`)).status).toBe(400);
    expect((await inboxReq(app, "GET", `/api/inbox/asks/${targetId}?fields=id,nonexistent`)).status).toBe(400);
    expect((await inboxReq(app, "GET", `/api/inbox/asks/${targetId}?fields=__proto__`)).status).toBe(400);
    expect((await inboxReq(app, "GET", `/api/inbox/asks/${targetId}?fields=`)).status).toBe(400);
  });

  test("MCP eliminates triple duplication, makes standard < full, and accurately reports pending/answered when fields omits status", async () => {
    const dir = makeTmpDir("swipedeck-u13-mcp-");
    cleanupDirs.push(dir);
    const { app } = makeApp({ dir });

    const toolsRes = await mcpCall(app, "tools/list");
    const tools = toolsRes.json.result.tools as Array<{ name: string; inputSchema: { properties: Record<string, any> } }>;
    const askTool = tools.find((t) => t.name === "ask_owner")!;
    const getTool = tools.find((t) => t.name === "get_answer")!;
    const listTool = tools.find((t) => t.name === "list_asks")!;
    expect(askTool.inputSchema.properties.options.items.properties.wake.enum).toEqual(["default", "immediate", "none"]);
    expect(askTool.inputSchema.properties.options.items.properties.onSelect.enum).toEqual(["none", "done"]);
    expect(getTool.inputSchema.properties.view.enum).toEqual(["minimal", "standard", "full"]);
    expect(getTool.inputSchema.properties.fields.type).toBe("array");
    expect(listTool.inputSchema.properties.view.enum).toEqual(["minimal", "standard", "full"]);
    expect(listTool.inputSchema.properties.fields.type).toBe("array");

    // L3 P1-2: Unanswered pending ask with fields omitting "status" MUST report "pending", NEVER "settled"
    const pendingCreate = await inboxReq(app, "POST", "/api/inbox/asks", { ...RICH_ASK, title: "Pending check" });
    const pendingId = pendingCreate.json.id as string;
    const pendingNoStatus = await mcpCall(app, "tools/call", {
      name: "get_answer",
      arguments: { askId: pendingId, fields: ["answers", "note"] },
    });
    const pendingText = pendingNoStatus.json.result.content[0].text as string;
    expect(pendingText).toContain("pending");
    expect(pendingText).not.toContain("settled");
    expect(pendingNoStatus.json.result.structuredContent).toEqual({});

    // Settle asks for compression & standard-vs-full tests
    const askIds: string[] = [];
    for (let i = 0; i < 6; i++) {
      const cr = await inboxReq(app, "POST", "/api/inbox/asks", { ...RICH_ASK, title: `${RICH_ASK.title} #${i + 1}` });
      askIds.push(cr.json.id);
      await browserPost(app, "/api/decide", {
        cardId: `inbox:${cr.json.id}`,
        botName: "ReleaseBot",
        itemNumber: cr.json.itemNumber,
        direction: "right",
        mode: "live",
        confirmLive: true,
      });
    }

    // Answered ask with fields omitting "status" still renders chosen answer label cleanly
    const answeredNoStatus = await mcpCall(app, "tools/call", {
      name: "get_answer",
      arguments: { askId: askIds[0], fields: ["answers", "note"] },
    });
    const answeredNoStatusText = answeredNoStatus.json.result.content[0].text as string;
    expect(answeredNoStatusText).toContain("answered");
    expect(answeredNoStatusText).toContain("本日午後にリリースする");

    // Compare full > default > standard > minimal wire sizes on get_answer
    const fullGet = await mcpCall(app, "tools/call", { name: "get_answer", arguments: { askId: askIds[0], view: "full" } });
    const defaultGet = await mcpCall(app, "tools/call", { name: "get_answer", arguments: { askId: askIds[0] } });
    const stdGet = await mcpCall(app, "tools/call", { name: "get_answer", arguments: { askId: askIds[0], view: "standard" } });
    const minGet = await mcpCall(app, "tools/call", { name: "get_answer", arguments: { askId: askIds[0], view: "minimal" } });
    const fieldsGet = await mcpCall(app, "tools/call", {
      name: "get_answer",
      arguments: { askId: askIds[0], fields: ["id", "status", "answers", "note", "handling", "answeredAt"] },
    });

    // Default and standard no longer append pretty-printed JSON into content[0].text (no triple duplication)
    expect((defaultGet.json.result.content[0].text as string)).not.toContain('{\n  "');
    expect((stdGet.json.result.content[0].text as string)).not.toContain('{\n  "');
    expect((minGet.json.result.content[0].text as string)).not.toContain('{\n  "');
    expect(stdGet.json.result.structuredContent.summary).toBeUndefined();
    expect(stdGet.bytes).toBeLessThan(defaultGet.bytes);
    expect(defaultGet.bytes).toBeLessThan(fullGet.bytes);
    expect(minGet.bytes).toBeLessThan(stdGet.bytes);
    expect(1 - minGet.bytes / fullGet.bytes).toBeGreaterThanOrEqual(0.75);

    expect(Object.keys(fieldsGet.json.result.structuredContent).sort()).toEqual(["answeredAt", "answers", "handling", "id", "note", "status"]);

    // list_asks: full > default > standard > minimal
    const fullList = await mcpCall(app, "tools/call", { name: "list_asks", arguments: { status: "all", limit: 20, view: "full" } });
    const defaultList = await mcpCall(app, "tools/call", { name: "list_asks", arguments: { status: "all", limit: 20 } });
    const stdList = await mcpCall(app, "tools/call", { name: "list_asks", arguments: { status: "all", limit: 20, view: "standard" } });
    const minList = await mcpCall(app, "tools/call", { name: "list_asks", arguments: { status: "all", limit: 20, view: "minimal" } });
    expect((defaultList.json.result.content[0].text as string)).not.toContain('{\n  "');
    expect(stdList.bytes).toBeLessThan(defaultList.bytes);
    expect(defaultList.bytes).toBeLessThan(fullList.bytes);
    expect(minList.bytes).toBeLessThan(stdList.bytes);
    expect(minList.json.result.structuredContent.asks).toHaveLength(7);

    // Invalid view / fields -> JSON-RPC -32602
    expect((await mcpCall(app, "tools/call", { name: "get_answer", arguments: { askId: askIds[0], view: "tiny" } })).json.error.code).toBe(-32602);
    expect((await mcpCall(app, "tools/call", { name: "list_asks", arguments: { fields: ["notAField"] } })).json.error.code).toBe(-32602);
  });
});

// ---------------------------------------------------------------------------
// U13-2: Inbox wake: "none" / onSelect: "done", ASCII `/` stripping, safety guards,
//        Orca honest action_required + watchAgent active
// ---------------------------------------------------------------------------

describe("U13-2: Inbox record_only, ASCII / stripping, safety guards & Orca honesty", () => {
  test("parsePlainOption & stripControlDirectives handle fullwidth ／ and ASCII / and strip raw directives from display detail", () => {
    expect(parsePlainOption("問題なし ／ 自動完了")).toMatchObject({ wake: "none", onSelect: "done" });
    expect(parsePlainOption("Done ／ Auto-done")).toMatchObject({ wake: "none", onSelect: "done" });
    expect(parsePlainOption("了解のみ ／ 起こさない")).toMatchObject({ wake: "none" });
    expect(parsePlainOption("Ack only ／ No-wake")).toMatchObject({ wake: "none" });

    // L2 P2-2 & R2 P2-3: ASCII `/` both leading and trailing preserve ASCII " / " (zero stray fullwidth ／)
    const leadingAscii = "起こさない / あなた: 内容を確認するだけ / 戻せる";
    expect(parsePlainOption(leadingAscii)).toMatchObject({ wake: "none", youDo: "内容を確認するだけ", reversible: "yes" });
    expect(stripControlDirectives(leadingAscii)).toBe("あなた: 内容を確認するだけ / 戻せる");
    expect(stripControlDirectives(leadingAscii)).not.toContain("起こさない");
    expect(stripControlDirectives(leadingAscii)).not.toContain("／");

    const enAscii = "auto-done / you: Review summary only / agent: Archives to history / reversible";
    expect(parsePlainOption(enAscii)).toMatchObject({ wake: "none", onSelect: "done", youDo: "Review summary only", botDoes: "Archives to history", reversible: "yes" });
    expect(stripControlDirectives(enAscii)).toBe("you: Review summary only / agent: Archives to history / reversible");
    expect(stripControlDirectives(enAscii)).not.toContain("／");

    // Fullwidth ／ input preserves fullwidth " ／ "
    const fullwidthJa = "起こさない ／ あなた: 内容確認のみ ／ 戻せる";
    expect(stripControlDirectives(fullwidthJa)).toBe("あなた: 内容確認のみ ／ 戻せる");

    const trailingAscii = "確認済みとして閉じる / auto-done";
    expect(parsePlainOption(trailingAscii)).toMatchObject({ wake: "none", onSelect: "done", effect: "確認済みとして閉じる" });
    expect(stripControlDirectives(trailingAscii)).toBe("確認済みとして閉じる");

    // Combined PR #40 balanced-bracket scanner + PR #41 control directives:
    // nested `（コメント／分からんは即時）` must NOT split mid-parenthesis while trailing directives still parse & strip.
    const nestedDone = "変わること: 記録のみで閉じる（コメント／分からんは即時） ／ 自動完了";
    expect(parsePlainOption(nestedDone)).toMatchObject({
      change: "記録のみで閉じる（コメント／分からんは即時）",
      wake: "none",
      onSelect: "done",
    });
    expect(parsePlainOption(nestedDone).effect).toBeUndefined();
    expect(stripControlDirectives(nestedDone)).toBe("変わること: 記録のみで閉じる（コメント／分からんは即時）");

    const nestedNoWake = "変わること: 記録のみ残す（コメント／分からんは即時） ／ 起こさない";
    expect(parsePlainOption(nestedNoWake)).toMatchObject({
      change: "記録のみ残す（コメント／分からんは即時）",
      wake: "none",
    });
    expect(parsePlainOption(nestedNoWake).onSelect).toBeUndefined();
    expect(parsePlainOption(nestedNoWake).effect).toBeUndefined();
    expect(stripControlDirectives(nestedNoWake)).toBe("変わること: 記録のみ残す（コメント／分からんは即時）");

    const nestedAsciiDone = "変わること: 記録のみで閉じる（コメント／分からんは即時） / auto-done";
    expect(parsePlainOption(nestedAsciiDone)).toMatchObject({
      change: "記録のみで閉じる（コメント／分からんは即時）",
      wake: "none",
      onSelect: "done",
    });
    expect(parsePlainOption(nestedAsciiDone).effect).toBeUndefined();
    expect(stripControlDirectives(nestedAsciiDone)).toBe("変わること: 記録のみで閉じる（コメント／分からんは即時）");

    // Leading standalone control directive before unlabelled prose also splits cleanly
    expect(parsePlainOption("auto-done / Confirm only")).toMatchObject({ wake: "none", onSelect: "done", effect: "Confirm only" });
    expect(stripControlDirectives("auto-done / Confirm only")).toBe("Confirm only");

    // buildQuestionCard never leaks raw control directives into opt.detail
    const qCard = buildQuestionCard({
      prompt: "確認",
      options: [{ label: "OK", detail: "起こさない / あなた: 確認のみ / 戻せる" }],
    }, 0);
    expect(qCard.choices.right?.wake).toBe("none");
    expect(qCard.choices.right?.detail).not.toContain("起こさない");
    expect(qCard.choices.right?.detail).toContain("あなた: 確認のみ");
  });

  test("Inbox wake: none + onSelect: done settles as record_only with clean summary, structured handling/onSelect, and readBackAt", async () => {
    const dir = makeTmpDir("swipedeck-u13-wake-");
    cleanupDirs.push(dir);
    let clock = 1_766_200_000_000;
    const { app } = makeApp({ dir, metricsNow: () => clock });

    const created = await inboxReq(app, "POST", "/api/inbox/asks", {
      agent: "OpsBot",
      title: "完了報告の確認",
      question: "この内容で完了にしてよいですか？",
      options: [
        { label: "表記OK（完了にする）", wake: "none", onSelect: "done", reversible: true },
        { label: "修正を依頼する", wake: "immediate", reversible: true },
      ],
      recommended: 0,
    });
    expect(created.status).toBe(201);
    const askId = created.json.id as string;

    const resolvedEvents: Array<{ type: string; handling?: string }> = [];
    app.inbox!.onChange((e) => {
      if (e.type === "ask_resolved") resolvedEvents.push({ type: e.type, handling: e.handling });
    });

    const decided = await browserPost(app, "/api/decide", {
      cardId: `inbox:${askId}`,
      botName: "OpsBot",
      itemNumber: created.json.itemNumber,
      direction: "right",
      mode: "live",
      confirmLive: true,
    });
    expect(decided.status).toBe(200);
    expect(decided.json.handling).toBe("record_only");
    expect(decided.json.onSelect).toBe("done");
    expect(decided.json.message).not.toContain("AI 起床なし");
    expect(decided.json.message).not.toContain("AI起床なし");
    expect(resolvedEvents).toEqual([{ type: "ask_resolved", handling: "record_only" }]);

    // L2 P1-1 & P2-1: History summary is clean (no concatenated Japanese suffix / no double parens) and carries structured handling & onSelect
    const histBefore = (await browserGet(app, "/api/history?limit=10")).json as HistoryResponse;
    expect(histBefore.items).toHaveLength(1);
    expect(histBefore.items[0]!.handling).toBe("record_only");
    expect(histBefore.items[0]!.onSelect).toBe("done");
    expect(histBefore.items[0]!.readBackAt).toBeNull();
    expect(histBefore.items[0]!.summary).toBe("表記OK（完了にする）");

    // Reading only fields=id,status does NOT prematurely stamp readBackAt
    const statusOnly = await inboxReq(app, "GET", `/api/inbox/asks/${askId}?fields=id,status`);
    expect(statusOnly.status).toBe(200);
    expect(app.inbox!.get(askId)!.resolution!.readBackAt).toBeNull();

    // Reading resolution via view=minimal stamps readBackAt once
    clock += 5_000;
    const readRes = await inboxReq(app, "GET", `/api/inbox/asks/${askId}?view=minimal`);
    expect(readRes.status).toBe(200);
    expect(readRes.json.ask.handling).toBe("record_only");
    expect(readRes.json.ask.onSelect).toBe("done");
    expect(readRes.json.ask.readBackAt).toBe(clock);

    const firstReadAt = clock;
    clock += 10_000;
    const readRes2 = await inboxReq(app, "GET", `/api/inbox/asks/${askId}?view=minimal`);
    expect(readRes2.json.ask.readBackAt).toBe(firstReadAt);

    const histAfter = (await browserGet(app, "/api/history?limit=10")).json as HistoryResponse;
    expect(histAfter.items[0]!.readBackAt).toBe(firstReadAt);
  });

  test("safety guard: owner note, comment, clarify, and sequence comment ALWAYS force handling: action_required", async () => {
    const dir = makeTmpDir("swipedeck-u13-guard-");
    cleanupDirs.push(dir);
    const { app } = makeApp({ dir });

    const mkWakeNoneAsk = async (title: string) => {
      const r = await inboxReq(app, "POST", "/api/inbox/asks", {
        agent: "OpsBot",
        title,
        question: "完了してよいですか？",
        options: [
          { label: "完了にする", wake: "none", onSelect: "done" },
          { label: "やり直す", wake: "default" },
        ],
        recommended: 0,
      });
      expect(r.status).toBe(201);
      return { id: r.json.id as string, itemNumber: r.json.itemNumber as number };
    };

    const a1 = await mkWakeNoneAsk("note 昇格テスト");
    const d1 = await browserPost(app, "/api/decide", {
      cardId: `inbox:${a1.id}`,
      botName: "OpsBot",
      itemNumber: a1.itemNumber,
      direction: "right",
      note: "ログだけ念のため保存しておいて",
      mode: "live",
      confirmLive: true,
    });
    expect(d1.status).toBe(200);
    expect(d1.json.handling).toBe("action_required");

    const a2 = await mkWakeNoneAsk("comment 昇格テスト");
    const d2 = await browserPost(app, "/api/comment", {
      cardId: `inbox:${a2.id}`,
      botName: "OpsBot",
      itemNumber: a2.itemNumber,
      text: "別の観点も確認したい",
      chips: [],
      mode: "live",
      confirmLive: true,
    });
    expect(d2.status).toBe(200);
    expect(d2.json.handling).toBe("action_required");

    const a3 = await mkWakeNoneAsk("clarify 昇格テスト");
    const d3 = await browserPost(app, "/api/clarify", {
      cardId: `inbox:${a3.id}`,
      botName: "OpsBot",
      itemNumber: a3.itemNumber,
      reason: "context",
      note: "どの変更の完了報告か教えて",
      mode: "live",
      confirmLive: true,
    });
    expect(d3.status).toBe(200);
    expect(d3.json.handling).toBe("action_required");

    const multiCreate = await inboxReq(app, "POST", "/api/inbox/asks", {
      agent: "OpsBot",
      title: "2問シーケンス昇格テスト",
      questions: [
        { prompt: "Q1", options: [{ label: "OK", wake: "none", onSelect: "done" }, { label: "NG" }], recommended: 0 },
        { prompt: "Q2", options: [{ label: "OK", wake: "none", onSelect: "done" }, { label: "NG" }], recommended: 0 },
      ],
    });
    const d4 = await browserPost(app, "/api/decide", {
      cardId: `inbox:${multiCreate.json.id}`,
      botName: "OpsBot",
      itemNumber: multiCreate.json.itemNumber,
      answers: [{ q: 0, dir: "right" }, { q: 1, comment: "Q2 は手動で調整して" }],
      mode: "live",
      confirmLive: true,
    });
    expect(d4.status).toBe(200);
    expect(d4.json.handling).toBe("action_required");

    expect((await inboxReq(app, "POST", "/api/inbox/asks", { agent: "OpsBot", title: "Bad wake", options: [{ label: "A", wake: "never" }] })).status).toBe(400);
    expect((await inboxReq(app, "POST", "/api/inbox/asks", { agent: "OpsBot", title: "Bad onSelect", options: [{ label: "A", onSelect: "archive" }] })).status).toBe(400);
  });

  test("L3 P1-1: Orca handoff stays honestly action_required with wakeTriggered: true and chatUnread.watchAgent active", async () => {
    const dir = makeTmpDir("swipedeck-u13-orca-honest-");
    cleanupDirs.push(dir);
    const metricsFile = join(dir, "metrics-events.jsonl");
    const watchedAgents: string[] = [];
    const sentCommands: string[][] = [];
    const runner = async (args: string[]) => {
      const cmd = args.filter((x) => !x.startsWith("--")).slice(0, 3).join(" ");
      if (cmd === "bot list") return { code: 0, stdout: JSON.stringify({ ok: true, result: { bots: [{ id: "b1", name: "OpsBot" }] } }), stderr: "" };
      if (cmd === "bot item list") {
        return {
          code: 0,
          stdout: JSON.stringify({
            ok: true,
            result: { items: [{ number: 12, owner: { name: "OpsBot" }, title: "Close check", status: "needs_you" }], counts: { needs_you: 1 } },
          }),
          stderr: "",
        };
      }
      if (cmd === "bot item show") {
        return {
          code: 0,
          stdout: JSON.stringify({
            ok: true,
            result: {
              item: { number: 12, owner: { name: "OpsBot" }, title: "Close check", status: "needs_you" },
              events: [
                {
                  id: "e12",
                  kind: "commented",
                  actor: { kind: "bot" },
                  data: {
                    ask: {
                      questions: [
                        {
                          prompt: "完了してよいですか？",
                          options: [
                            { label: "完了にする", detail: "そのまま閉じる ／ 自動完了" },
                            { label: "修正する", detail: "追加工数あり" },
                          ],
                          recommended: 0,
                        },
                      ],
                    },
                  },
                },
              ],
            },
          }),
          stderr: "",
        };
      }
      if (args[0] === "orchestration" && args[1] === "send") {
        sentCommands.push(args);
        return { code: 0, stdout: "{}", stderr: "" };
      }
      return { code: 0, stdout: JSON.stringify({ ok: true, result: { chats: [] } }), stderr: "" };
    };

    const { app } = makeApp({ dir, runner, metricsPath: metricsFile });
    const origWatch = app.chatUnread.watchAgent.bind(app.chatUnread);
    app.chatUnread.watchAgent = (agent: string, since?: number) => {
      watchedAgents.push(agent);
      return origWatch(agent, since);
    };

    const q = await app.providerRegistry.fetchQueue();
    const orcaCard = q.cards.find((c) => c.id === "orca:OpsBot:12")!;

    const dec = await browserPost(app, "/api/decide", {
      cardId: orcaCard.id,
      botName: "OpsBot",
      itemNumber: 12,
      direction: "right",
      mode: "live",
      confirmLive: true,
    });
    expect(dec.status).toBe(200);
    // Honest: Orca sent `--type handoff`, so handling is action_required, watchAgent ran, and telemetry logs wakeTriggered: true
    expect(sentCommands).toHaveLength(1);
    expect(dec.json.handling).toBe("action_required");
    expect(watchedAgents).toEqual(["OpsBot"]);
    const events = readFileSync(metricsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(events.find((e) => e.type === "delivery_dispatched" && e.targetKind === "orca_chat")).toMatchObject({ wakeTriggered: true });
    expect(events.find((e) => e.type === "card_settled" && e.source === "orca")).toMatchObject({
      handling: "action_required",
      deliveryMode: "immediate",
    });
  });
});

// ---------------------------------------------------------------------------
// U13-1 & L3 P1-3 / P2-2 / P2-3 / P3-1: Metrics, scoping, cancel exclusion, env & sanitization
// ---------------------------------------------------------------------------

describe("U13-1 & L3 R1: metrics-events.jsonl, SWIPEDECK_METRICS_PATH, scoping, cancel exclusion & sanitization", () => {
  test("logs zero-secret events, scopes list_asks readBackAt to explicit agent, excludes cancel_ask from recordOnly.total, and clamps byAgent", async () => {
    const dir = makeTmpDir("swipedeck-u13-metrics-");
    cleanupDirs.push(dir);
    const metricsFile = join(dir, "metrics-events.jsonl");
    let now = 1_766_200_000_000;
    const { app } = makeApp({ dir, metricsPath: metricsFile, metricsNow: () => now });

    const SECRET_TITLE = "ULTRA_SECRET_TITLE_9981";
    const SECRET_CONTEXT = "DO_NOT_LOG_BODY_TOKEN_sk_live_55555";
    const SECRET_OPTION = "SECRET_OPTION_LABEL_7741";
    const SECRET_NOTE = "PRIVATE_OWNER_NOTE_3319";
    const SECRET_PATH = join(dir, "private-secret-image.png");

    // Ask 1: AlphaAgent normal ask
    const cr1 = await inboxReq(app, "POST", "/api/inbox/asks", {
      agent: "AlphaAgent",
      title: SECRET_TITLE,
      context: SECRET_CONTEXT,
      question: "確認してください",
      options: [{ label: SECRET_OPTION, reversible: true }, { label: "保留", reversible: true }],
      media: [{ path: SECRET_PATH, name: "secret.png" }],
      recommended: 0,
    });
    expect(cr1.status).toBe(201);
    await inboxReq(app, "GET", `/api/inbox/asks/${cr1.json.id}?view=minimal`); // miss

    now += 2_000;
    await browserPost(app, "/api/decide", {
      cardId: `inbox:${cr1.json.id}`,
      botName: "AlphaAgent",
      itemNumber: cr1.json.itemNumber,
      direction: "right",
      note: SECRET_NOTE,
      mode: "live",
      confirmLive: true,
    });
    now += 3_000;
    await inboxReq(app, "GET", `/api/inbox/asks/${cr1.json.id}?view=minimal`); // hit

    // Ask 2 & Ask 3: BetaAgent record_only asks
    const cr2 = await inboxReq(app, "POST", "/api/inbox/asks", {
      agent: "BetaAgent",
      title: "完了確認 A",
      options: [{ label: "完了", wake: "none", onSelect: "done" }, { label: "やり直す" }],
      recommended: 0,
    });
    const cr3 = await inboxReq(app, "POST", "/api/inbox/asks", {
      agent: "BetaAgent",
      title: "完了確認 B",
      options: [{ label: "完了", wake: "none", onSelect: "done" }, { label: "やり直す" }],
      recommended: 0,
    });
    for (const cr of [cr2, cr3]) {
      await browserPost(app, "/api/decide", {
        cardId: `inbox:${cr.json.id}`,
        botName: "BetaAgent",
        itemNumber: cr.json.itemNumber,
        direction: "right",
        mode: "live",
        confirmLive: true,
      });
    }

    // Ask 4: BetaAgent cancels its own ask via DELETE (L3 P2-2: must NOT inflate recordOnly.total!)
    const cr4 = await inboxReq(app, "POST", "/api/inbox/asks", {
      agent: "BetaAgent",
      title: "Cancelled ask",
      options: [{ label: "A" }, { label: "B" }],
    });
    expect((await inboxReq(app, "DELETE", `/api/inbox/asks/${cr4.json.id}`)).status).toBe(200);

    // L3 P2-2: Unfiltered GET /api/inbox/asks must NOT stamp BetaAgent's readBackAt
    await inboxReq(app, "GET", "/api/inbox/asks?status=all&view=minimal");
    expect(app.inbox!.get(cr2.json.id)!.resolution!.readBackAt).toBeNull();
    expect(app.inbox!.get(cr3.json.id)!.resolution!.readBackAt).toBeNull();

    // L3 P2-2: Agent-scoped list with fields=id,status (no resolution data) must NOT stamp readBackAt
    await inboxReq(app, "GET", "/api/inbox/asks?status=answered&agent=BetaAgent&fields=id,status");
    await mcpCall(app, "tools/call", { name: "list_asks", arguments: { agent: "BetaAgent", fields: ["status"] } });
    expect(app.inbox!.get(cr2.json.id)!.resolution!.readBackAt).toBeNull();

    // Read Ask 2 via get_answer -> readBackRate = 1/2 = 0.5 (cancelled Ask 4 NOT in denominator!)
    now += 4_000;
    await inboxReq(app, "GET", `/api/inbox/asks/${cr2.json.id}?view=minimal`);
    await inboxReq(app, "GET", `/api/inbox/asks/${cr2.json.id}?view=minimal`); // repeat does not double-count

    expect(statSync(metricsFile).mode & 0o777).toBe(0o600);
    const rawLog = readFileSync(metricsFile, "utf8");
    for (const forbidden of [SECRET_TITLE, SECRET_CONTEXT, SECRET_OPTION, SECRET_NOTE, SECRET_PATH, TOKEN]) {
      expect(rawLog).not.toContain(forbidden);
    }

    const mBeta = await inboxReq(app, "GET", "/api/inbox/metrics?window=7d&agent=BetaAgent");
    expect(mBeta.json.recordOnly).toEqual({ total: 2, readBack: 1, readBackRate: 0.5 });
    expect(mBeta.json.byAgent.BetaAgent.recordOnly).toBe(2);
    expect(mBeta.json.byAgent.BetaAgent.recordOnlyReadBack).toBe(1);

    // Agent-scoped list exposing resolution stamps Ask 3 -> readBackRate = 1.0
    await inboxReq(app, "GET", "/api/inbox/asks?status=answered&agent=BetaAgent&view=minimal");
    const mBetaAfter = await inboxReq(app, "GET", "/api/inbox/metrics?window=all&agent=BetaAgent");
    expect(mBetaAfter.json.recordOnly).toEqual({ total: 2, readBack: 2, readBackRate: 1 });

    // Window 7d excludes older events while byAgent.recordOnlyReadBack stays clamped <= recordOnly
    now += 8 * 24 * 3600_000;
    app.metrics.recordInboxPoll({ agent: "BetaAgent", tool: "get_answer", hit: true, responseBytes: 120, readBackRecordOnly: 1, at: now });
    const mWindow = await inboxReq(app, "GET", "/api/inbox/metrics?window=7d&agent=BetaAgent");
    expect(mWindow.json.recordOnly.total).toBe(0);
    expect(mWindow.json.recordOnly.readBack).toBe(0);
    expect(mWindow.json.byAgent.BetaAgent.recordOnly).toBe(0);
    expect(mWindow.json.byAgent.BetaAgent.recordOnlyReadBack).toBe(0);
  });

  test("L3 P1-3 & P3-1: SWIPEDECK_METRICS_PATH env precedence, invalid-path graceful fallback, and load() chmod 0600", () => {
    const dir = makeTmpDir("swipedeck-u13-env-");
    cleanupDirs.push(dir);
    const customMetrics = join(dir, "custom-env-metrics.jsonl");
    const prevEnv = process.env.SWIPEDECK_METRICS_PATH;

    try {
      // 1) SWIPEDECK_METRICS_PATH is honored even when history.path is set
      process.env.SWIPEDECK_METRICS_PATH = customMetrics;
      const appEnv = createApp({
        providers: "inbox",
        inboxToken: TOKEN,
        inboxStorePath: join(dir, "inbox.json"),
        historyStorePath: join(dir, "history.json"),
        questionGateEnabled: false,
        lexiconPath: null,
        railPrefsPath: null,
        notifySettingsPath: null,
        agentActivityPath: null,
        chatReadStatePath: null,
        inboxChannelsPath: null,
        chatAttachmentsDir: null,
        historyMediaDir: null,
        botReplyAttachmentsStorePath: null,
        botAvatars: new BotAvatars({ botsDir: dir, assetsDir: dir }),
        log: () => {},
      });
      expect(appEnv.metrics.path).toBe(customMetrics);

      // 2) Invalid SWIPEDECK_METRICS_PATH degrades gracefully to in-memory without crashing createApp()
      process.env.SWIPEDECK_METRICS_PATH = "relative/invalid/path.jsonl";
      const appBad = createApp({
        providers: "inbox",
        inboxToken: TOKEN,
        inboxStorePath: join(dir, "inbox2.json"),
        historyStorePath: join(dir, "history2.json"),
        questionGateEnabled: false,
        lexiconPath: null,
        railPrefsPath: null,
        notifySettingsPath: null,
        agentActivityPath: null,
        chatReadStatePath: null,
        inboxChannelsPath: null,
        chatAttachmentsDir: null,
        historyMediaDir: null,
        botReplyAttachmentsStorePath: null,
        botAvatars: new BotAvatars({ botsDir: dir, assetsDir: dir }),
        log: () => {},
      });
      expect(appBad.metrics.path).toBeNull();
    } finally {
      if (prevEnv === undefined) delete process.env.SWIPEDECK_METRICS_PATH;
      else process.env.SWIPEDECK_METRICS_PATH = prevEnv;
    }

    // 3) L3 P3-1: pre-existing permissive 0644 file is tightened to 0600 during load()
    const permFile = join(dir, "permissive-metrics.jsonl");
    writeFileSync(
      permFile,
      JSON.stringify({ type: "inbox_poll", at: 1_766_200_000_000, agent: "PermBot", tool: "get_answer", hit: true, responseBytes: 100 }) + "\n",
      { mode: 0o644 },
    );
    chmodSync(permFile, 0o644);
    expect(statSync(permFile).mode & 0o777).toBe(0o644);
    const loaded = new MetricsStore({ path: permFile });
    expect(loaded.size).toBe(1);
    expect(statSync(permFile).mode & 0o777).toBe(0o600);

    // 4) Size rotation & symlink refusal
    const rotFile = join(dir, "rotate-metrics.jsonl");
    const store = new MetricsStore({ path: rotFile, maxBytes: 1200, maxEvents: 50 });
    for (let i = 0; i < 40; i++) {
      store.recordInboxPoll({ agent: "RotateBot", tool: "get_answer", hit: i % 2 === 0, responseBytes: 150 + i, at: 1_766_200_000_000 + i * 1000 });
    }
    expect(statSync(rotFile).mode & 0o777).toBe(0o600);
    expect(statSync(rotFile).size).toBeLessThanOrEqual(1200);
    const linkPath = join(dir, "symlink-metrics.jsonl");
    symlinkSync(rotFile, linkPath);
    const symStore = new MetricsStore({ path: linkPath });
    symStore.recordInboxPoll({ agent: "LinkBot", tool: "get_answer", hit: false, responseBytes: 99 });
    expect(readFileSync(rotFile, "utf8")).not.toContain("LinkBot");
  });

  test("L3 P2-3: GenericInbox.load() strips invalid resolution fields and HistoryStore.findByRequestId() preserves handling", () => {
    const dir = makeTmpDir("swipedeck-u13-hydrate-");
    cleanupDirs.push(dir);
    const inboxFile = join(dir, "inbox.json");
    writeFileSync(
      inboxFile,
      JSON.stringify({
        v: 1,
        nextItemNumber: 2,
        asks: [
          {
            id: "0123456789abcdef01234567",
            itemNumber: 1,
            agent: "OpsBot",
            title: "Corrupt resolution fields",
            context: "",
            terms: [],
            questions: [],
            media: [],
            links: [],
            doneMeans: "",
            status: "answered",
            createdAt: 1_766_200_000_000,
            updatedAt: 1_766_200_001_000,
            resolution: {
              status: "answered",
              summary: "OK",
              handling: "bogus_handling",
              onSelect: "bogus_on_select",
              readBackAt: "not-a-number",
              answeredAt: 1_766_200_001_000,
            },
          },
        ],
      }),
      { mode: 0o600 },
    );
    const box = new GenericInbox({ storePath: inboxFile, register: () => null });
    const loaded = box.get("0123456789abcdef01234567")!;
    expect(loaded.resolution!.handling).toBeUndefined();
    expect(loaded.resolution!.onSelect).toBeUndefined();
    expect(loaded.resolution!.readBackAt).toBeUndefined();

    // HistoryStore.findByRequestId() preserves handling/onSelect across reload
    const histFile = join(dir, "history.json");
    const h1 = new HistoryStore({ path: histFile });
    h1.add({
      cardId: "orca:OpsBot:42",
      source: "orca",
      agent: "OpsBot",
      itemNumber: 42,
      title: "Orca replay test",
      kind: "decide",
      summary: "OK",
      handling: "action_required",
      requestId: "req_replay_123456",
    });
    const h2 = new HistoryStore({ path: histFile });
    const replayed = h2.findByRequestId("req_replay_123456");
    expect(replayed?.result?.handling).toBe("action_required");
  });

  test("F-R4-01: HTTP view=minimal / fields and MCP conciseProjectedText preserve per-question & top-level comment attachments", async () => {
    const dir = makeTmpDir("swipedeck-u13-att-proj-");
    cleanupDirs.push(dir);
    const { app } = makeApp({ dir });

    const uploadPng = async (name: string) => {
      // Minimal valid 1x1 PNG
      const png = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
        0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x60, 0x00, 0x00, 0x00,
        0x02, 0x00, 0x01, 0xe2, 0x21, 0xbc, 0x33, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
        0x42, 0x60, 0x82,
      ]);
      const form = new FormData();
      form.append("file", new File([png], name, { type: "image/png" }), name);
      const res = await app.fetch(
        new Request("http://127.0.0.1:4177/api/comment/attachment", {
          method: "POST",
          headers: { host: "127.0.0.1:4177", origin: "http://127.0.0.1:4177", "x-swipedeck-token": app.token },
          body: form,
        }),
      );
      expect(res.status).toBe(201);
      const data = (await res.json()) as { attachment: { id: string; name: string } };
      return data.attachment;
    };

    const att1 = await uploadPng("q1-text-and-img.png");
    const att2 = await uploadPng("q2-img-only.png");
    const att3 = await uploadPng("top-comment-only.png");

    // 1) Multi-question decision with per-question comment attachments (text+attachment and attachment-only comment: "")
    const seqCreated = await inboxReq(app, "POST", "/api/inbox/asks", {
      agent: "MediaBot",
      title: "Multi-question attachment projection check",
      session: "triple",
      context: "Long context explaining deployment options and migration details for wire size ordering.",
      questions: [
        {
          prompt: "Question 1 layout?",
          options: [
            { label: "Option A", detail: "変わること: Keep layout A ／ よい点: Fast ／ 戻せる", wake: "none", onSelect: "done", reversible: true },
            { label: "Option B", detail: "変わること: Try layout B ／ よい点: Compact ／ 戻せる", reversible: true },
          ],
        },
        {
          prompt: "Question 2 visual?",
          options: [
            { label: "Light", detail: "変わること: Light theme ／ よい点: Bright ／ 戻せる", wake: "none", reversible: true },
            { label: "Dark", detail: "変わること: Dark theme ／ よい点: Calm ／ 戻せる", reversible: true },
          ],
        },
        { prompt: "Question 3 view?", options: [{ label: "Grid" }, { label: "List" }] },
      ],
    });
    expect(seqCreated.status).toBe(201);
    const seqId = seqCreated.json.id as string;

    const seqDecide = await browserPost(app, "/api/decide", {
      cardId: `inbox:${seqId}`,
      botName: "MediaBot",
      itemNumber: seqCreated.json.itemNumber,
      answers: [
        { q: 0, comment: "See attached screenshot", attachmentIds: [att1.id] },
        { q: 1, comment: "", attachmentIds: [att2.id] },
        { q: 2, dir: "right" },
      ],
      mode: "live",
      confirmLive: true,
    });
    expect(seqDecide.status).toBe(200);
    expect(seqDecide.json.handling).toBe("action_required");

    // HTTP ?view=minimal and ?view=minimal&fields=answers preserve attachments with /api/inbox/attachments/<id> URLs
    const seqHttpMin = await inboxReq(app, "GET", `/api/inbox/asks/${seqId}?view=minimal`);
    expect(seqHttpMin.status).toBe(200);
    expect(seqHttpMin.json.ask.answers).toHaveLength(3);
    expect(seqHttpMin.json.ask.answers[0].attachments?.[0]?.url).toBe(`/api/inbox/attachments/${att1.id}`);
    expect(seqHttpMin.json.ask.answers[1].attachments?.[0]?.url).toBe(`/api/inbox/attachments/${att2.id}`);

    const seqHttpFields = await inboxReq(app, "GET", `/api/inbox/asks/${seqId}?view=minimal&fields=answers`);
    expect(seqHttpFields.status).toBe(200);
    expect(seqHttpFields.json.ask.answers[0].attachments?.[0]?.id).toBe(att1.id);
    expect(seqHttpFields.json.ask.answers[1].attachments?.[0]?.id).toBe(att2.id);

    // MCP get_answer view=minimal/standard/full & fields=["answers"] preserve attachments + wire-byte ordering
    const seqMcpMin = await mcpCall(app, "tools/call", { name: "get_answer", arguments: { askId: seqId, view: "minimal" } });
    const seqMcpStd = await mcpCall(app, "tools/call", { name: "get_answer", arguments: { askId: seqId, view: "standard" } });
    const seqMcpFull = await mcpCall(app, "tools/call", { name: "get_answer", arguments: { askId: seqId, view: "full" } });
    const seqMcpFields = await mcpCall(app, "tools/call", { name: "get_answer", arguments: { askId: seqId, view: "minimal", fields: ["answers"] } });

    expect(seqMcpMin.bytes).toBeLessThan(seqMcpStd.bytes);
    expect(seqMcpStd.bytes).toBeLessThan(seqMcpFull.bytes);
    const seqMinText = seqMcpMin.json.result.content[0].text as string;
    expect(seqMinText).toContain("See attached screenshot");
    expect(seqMinText).toContain("q1-text-and-img.png");
    expect(seqMinText).toContain(`/api/inbox/attachments/${att1.id}`);
    expect(seqMinText).toContain("q2-img-only.png");
    expect(seqMinText).toContain(`/api/inbox/attachments/${att2.id}`);
    expect(seqMcpMin.json.result.structuredContent.answers[0].attachments[0].url).toBe(`/api/inbox/attachments/${att1.id}`);
    expect(seqMcpMin.json.result.structuredContent.answers[1].attachments[0].url).toBe(`/api/inbox/attachments/${att2.id}`);
    expect(seqMcpFields.json.result.content[0].text).toContain(`/api/inbox/attachments/${att2.id}`);
    expect(seqMcpFields.json.result.structuredContent.answers[1].attachments[0].id).toBe(att2.id);

    // 2) Top-level attachment-only comment (text: "", chips: [], attachments: [att3])
    const cmtCreated = await inboxReq(app, "POST", "/api/inbox/asks", {
      agent: "MediaBot",
      title: "Attachment-only top-level comment check",
      session: "image",
      question: "Proceed with release?",
      options: [
        { label: "Approve", wake: "none", onSelect: "done", reversible: true },
        { label: "Hold", reversible: true },
      ],
    });
    expect(cmtCreated.status).toBe(201);
    const cmtId = cmtCreated.json.id as string;

    const cmtRes = await browserPost(app, "/api/comment", {
      cardId: `inbox:${cmtId}`,
      botName: "MediaBot",
      itemNumber: cmtCreated.json.itemNumber,
      text: "",
      chips: [],
      attachmentIds: [att3.id],
      mode: "live",
      confirmLive: true,
    });
    expect(cmtRes.status).toBe(200);

    // HTTP ?view=minimal and ?view=minimal&fields=comment retain comment.attachments
    const cmtHttpMin = await inboxReq(app, "GET", `/api/inbox/asks/${cmtId}?view=minimal`);
    expect(cmtHttpMin.status).toBe(200);
    expect(cmtHttpMin.json.ask.comment.attachments).toHaveLength(1);
    expect(cmtHttpMin.json.ask.comment.attachments[0].url).toBe(`/api/inbox/attachments/${att3.id}`);

    const cmtHttpFields = await inboxReq(app, "GET", `/api/inbox/asks/${cmtId}?view=minimal&fields=comment`);
    expect(cmtHttpFields.status).toBe(200);
    expect(cmtHttpFields.json.ask.comment.attachments).toHaveLength(1);
    expect(cmtHttpFields.json.ask.comment.attachments[0].id).toBe(att3.id);

    // MCP get_answer & list_asks view=minimal surface attachment URL/name and NEVER emit "(chips)"
    const cmtMcpMin = await mcpCall(app, "tools/call", { name: "get_answer", arguments: { askId: cmtId, view: "minimal" } });
    const cmtMcpFields = await mcpCall(app, "tools/call", { name: "get_answer", arguments: { askId: cmtId, view: "minimal", fields: ["comment"] } });
    const cmtMinText = cmtMcpMin.json.result.content[0].text as string;
    expect(cmtMinText).not.toContain("(chips)");
    expect(cmtMinText).toContain("1 attachment");
    expect(cmtMinText).toContain("top-comment-only.png");
    expect(cmtMinText).toContain(`/api/inbox/attachments/${att3.id}`);
    expect(cmtMcpMin.json.result.structuredContent.comment.attachments[0].url).toBe(`/api/inbox/attachments/${att3.id}`);
    expect(cmtMcpFields.json.result.content[0].text).not.toContain("(chips)");
    expect(cmtMcpFields.json.result.content[0].text).toContain(`/api/inbox/attachments/${att3.id}`);

    await checkListViews(app, "triple", seqId, "answered", "action_required", [att1, att2]);
    await checkListViews(app, "image", cmtId, "comment", "action_required", [att3]);
  });

  for (const session of ["text", "single", "record_only"]) {
    test(`list_asks preserves context and strictly orders HTTP and MCP bytes for ${session}`, async () => {
      const { app, dir } = makeApp();
      cleanupDirs.push(dir);
      const created = await inboxReq(app, "POST", "/api/inbox/asks", {
        agent: "ListBot", title: "Review", session,
        options: [{ label: "OK", wake: session === "record_only" ? "none" : "default" }, { label: "Hold" }],
      });
      expect(created.status).toBe(201);
      const { id, itemNumber } = created.json;
      const comment = session === "text";
      const settled = await browserPost(app, comment ? "/api/comment" : "/api/decide", {
        cardId: `inbox:${id}`, botName: "ListBot", itemNumber, mode: "live", confirmLive: true,
        ...(comment ? { text: "確認お願いします", chips: [] } : { direction: "right" }),
      });
      expect(settled.status).toBe(200);
      await checkListViews(app, session, id, comment ? "comment" : "answered", session === "record_only" ? "record_only" : "action_required");
    });
  }

  // L4 R6 Matrix 3.2: input, lookup, and stored display name (if sanitized on write).
  for (const [agent, query, display = agent] of [
    ["Foo   Bar", "Foo   Bar"],
    ["Foo   Bar", "Foo Bar"],
    ["Alpha Beta", "Alpha   Beta"],
    ["Tab\t\tAgent", "Tab\t\tAgent", "Tab Agent"],
    ["Full\u3000\u3000Space", "Full\u3000\u3000Space", "Full Space"],
    ["Ａｌｐｈａ\u3000Ｂｅｔａ", "Ａｌｐｈａ\u3000Ｂｅｔａ", "Ａｌｐｈａ Ｂｅｔａ"],
    ["Ａｌｐｈａ\u3000Ｂｅｔａ", "alpha beta", "Ａｌｐｈａ Ｂｅｔａ"],
    ["Ａｇｅｎｔ１", "Agent1"],
    ["Agent2", "Ａｇｅｎｔ２"],
    ["ｶﾀｶﾅ", "カタカナ"],
  ] as const) {
    test(`R6 agent lookup ${JSON.stringify(agent)} via ${JSON.stringify(query)} across HTTP, metrics and MCP`, async () => {
      const { app, dir } = makeApp();
      cleanupDirs.push(dir);
      const ask = { agent, title: "Check", options: [{ label: "OK" }, { label: "Hold" }] };
      const created = await inboxReq(app, "POST", "/api/inbox/asks", ask);
      expect(created.status).toBe(201);
      const owner = await mcpCall(app, "tools/call", { name: "ask_owner", arguments: { ...ask, wait: false } });
      expect(owner.json.result.isError).toBe(false);
      const ids = [owner.json.result.structuredContent.askId, created.json.id];
      expect((await inboxReq(app, "POST", "/api/inbox/asks", { ...ask, agent: "Unrelated" })).status).toBe(201);

      const filter = encodeURIComponent(query);
      const http = await inboxReq(app, "GET", `/api/inbox/asks?status=all&agent=${filter}`);
      const mcp = await mcpCall(app, "tools/call", { name: "list_asks", arguments: { status: "all", agent: query } });
      const metrics = await inboxReq(app, "GET", `/api/inbox/metrics?agent=${filter}`);
      expect(http.json.asks.map((a: { id: string }) => a.id)).toEqual(ids);
      expect(http.json.asks.map((a: { agent: string }) => a.agent)).toEqual([display, display]);
      expect(mcp.json.result.structuredContent.asks.map((a: { askId: string }) => a.askId)).toEqual(ids);
      expect(metrics.json.counts.created).toBe(2);
      expect(metrics.json.byAgent[display].created).toBe(2);
    });
  }

  test("R6 agent lookup stamps only exact normalized matches, including when another agent shares the prefix", async () => {
    let now = Date.now();
    const { app, dir } = makeApp({ metricsNow: () => now });
    cleanupDirs.push(dir);
    const settle = async (agent: string) => {
      const created = await inboxReq(app, "POST", "/api/inbox/asks", {
        agent, title: "Review", options: [{ label: "OK", wake: "none" }, { label: "Hold" }],
      });
      const { id, cardId, itemNumber } = created.json;
      const decision = await browserPost(app, "/api/decide", {
        cardId, itemNumber, botName: agent, direction: "right", mode: "live", confirmLive: true,
      });
      expect(decision.json.handling).toBe("record_only");
      return () => app.inbox!.get(id)!.resolution!.readBackAt;
    };
    const alpha = await settle("Ａｌｐｈａ   Team");
    const beta = await settle("Alpha Team Beta");
    const agent = "alpha\t\tteam";
    const list = (fields?: string[]) => mcpCall(app, "tools/call", { name: "list_asks", arguments: { agent, fields } });
    expect((await list(["status"])).json.result.structuredContent.count).toBe(2);
    expect([alpha(), beta()]).toEqual([null, null]);
    await list();
    const first = now;
    expect([alpha(), beta()]).toEqual([first, null]);
    now += 1000;
    await list();
    const metrics = await inboxReq(app, "GET", "/api/inbox/metrics?agent=alpha%20team");
    expect(metrics.json.byAgent["Ａｌｐｈａ   Team"].recordOnlyReadBack).toBe(1);
    expect(metrics.json.recordOnly).toEqual({ total: 1, readBack: 1, readBackRate: 1 });
    expect([alpha(), beta()]).toEqual([first, null]);
    await inboxReq(app, "GET", "/api/inbox/asks?status=all&agent=ALPHA%20%20TEAM%20BETA");
    expect([alpha(), beta()]).toEqual([first, now]);
  });

  test("F-R4-03: MetricsStore.summarize and GET /api/inbox/metrics normalize agent filter via normalizeAgentKey", async () => {
    const dir = makeTmpDir("swipedeck-u13-metrics-norm-");
    cleanupDirs.push(dir);
    const { app } = makeApp({ dir });

    const created = await inboxReq(app, "POST", "/api/inbox/asks", {
      agent: "Ops Bot",
      title: "Agent key normalization test",
      question: "OK?",
      options: [{ label: "Yes", wake: "none", onSelect: "done", reversible: true }],
    });
    expect(created.status).toBe(201);

    // Query with uncollapsed internal whitespace and full-width NFKC characters + ideographic space
    const qSpaces = await inboxReq(app, "GET", `/api/inbox/metrics?window=7d&agent=${encodeURIComponent("  Ops   Bot  ")}`);
    expect(qSpaces.status).toBe(200);
    expect(qSpaces.json.counts.created).toBe(1);

    const qNfkc = await inboxReq(app, "GET", `/api/inbox/metrics?window=7d&agent=${encodeURIComponent("Ｏｐｓ　Ｂｏｔ")}`);
    expect(qNfkc.status).toBe(200);
    expect(qNfkc.json.counts.created).toBe(1);

    // Direct MetricsStore.summarize check
    const store = new MetricsStore({ path: null });
    store.recordCardCreated({ source: "inbox", agent: "Ops Bot", cardChars: 120, optionChars: 40, gateOutcome: "pass" });
    expect(store.summarize({ window: "all", agent: "Ops   Bot" }).counts.created).toBe(1);
    expect(store.summarize({ window: "all", agent: "Ｏｐｓ　Ｂｏｔ" }).counts.created).toBe(1);
    expect(store.summarize({ window: "all", agent: "Other Bot" }).counts.created).toBe(0);
  });
});
