// Item #489 — U13 Phase 1 token-saving & zero-secret metrics tests:
//   - U13-4a: HTTP Inbox projection (`?view=minimal|standard|full`, `?fields=...`), backward compat & ~90% compression
//   - U13-4b: MCP triple-duplication elimination (`toolResult` compact text) & wire-size reduction
//   - U13-4c: Orca `clearDirective()` 1-line compression (~170 chars) + no unnecessary `orca orchestration reply`
//   - U13-2:  `wake: "none"` / `onSelect: "done"`, `handling`, `readBackAt`, safety guard forced upgrades, `watchAgent` skip
//   - U13-1:  `metrics-events.jsonl` (0600, size rotation, zero secrets/bodies/paths) & `GET /api/inbox/metrics`

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePlainOption } from "../../src/server/ask";
import { clearDirective, formatAnswerMessage } from "../../src/server/orca-adapter";
import { createApp } from "../../src/server/index";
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
  return { status: res.status, text, bytes: Buffer.byteLength(text, "utf8"), json: JSON.parse(text) };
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
// U13-4a & U13-4b: HTTP projection & MCP triple-duplication elimination
// ---------------------------------------------------------------------------

describe("U13-4a & U13-4b: HTTP view/fields projection & MCP wire compression", () => {
  test("HTTP GET /api/inbox/asks/:id and /api/inbox/asks preserve legacy default and compress ~90% with view=minimal", async () => {
    const dir = makeTmpDir("swipedeck-u13-proj-");
    cleanupDirs.push(dir);
    const { app } = makeApp({ dir });

    // Create & settle 10 rich asks to measure both single-ask and list compression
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
    const fieldsRes = await inboxReq(app, "GET", `/api/inbox/asks/${targetId}?fields=id,status,answers,note,handling,answeredAt`);

    expect(fullRes.status).toBe(200);
    expect(explicitFull.json).toEqual(fullRes.json);
    // Legacy full retains questions/media/links/resolution.summary
    expect(Array.isArray(fullRes.json.ask.questions)).toBe(true);
    expect(fullRes.json.ask.resolution.summary).toContain("本日午後にリリースする");

    // Standard drops bulky questions[] while keeping resolution
    expect(stdRes.json.ask.questions).toBeUndefined();
    expect(stdRes.json.ask.resolution.status).toBe("answered");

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

    // List endpoint compression
    const listFull = await inboxReq(app, "GET", "/api/inbox/asks?status=all&limit=20");
    const listMin = await inboxReq(app, "GET", "/api/inbox/asks?status=all&limit=20&view=minimal");
    expect(listFull.json.asks).toHaveLength(10);
    expect(listMin.json.asks).toHaveLength(10);
    const listCompression = 1 - listMin.bytes / listFull.bytes;
    expect(listCompression).toBeGreaterThanOrEqual(0.85);

    // Invalid view / fields return 400
    expect((await inboxReq(app, "GET", `/api/inbox/asks/${targetId}?view=bogus`)).status).toBe(400);
    expect((await inboxReq(app, "GET", `/api/inbox/asks/${targetId}?fields=id,nonexistent`)).status).toBe(400);
    expect((await inboxReq(app, "GET", `/api/inbox/asks/${targetId}?fields=`)).status).toBe(400);
  });

  test("MCP get_answer and list_asks eliminate triple duplication and slash wire bytes with view=minimal / fields", async () => {
    const dir = makeTmpDir("swipedeck-u13-mcp-");
    cleanupDirs.push(dir);
    const { app } = makeApp({ dir });

    // tools/list advertises view/fields on get_answer & list_asks, and wake/onSelect on ask_owner options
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

    const fullGet = await mcpCall(app, "tools/call", { name: "get_answer", arguments: { askId: askIds[0] } });
    const minGet = await mcpCall(app, "tools/call", { name: "get_answer", arguments: { askId: askIds[0], view: "minimal" } });
    const fieldsGet = await mcpCall(app, "tools/call", {
      name: "get_answer",
      arguments: { askId: askIds[0], fields: ["id", "status", "answers", "note", "handling", "answeredAt"] },
    });

    // Minimal text is 1 concise line without pretty-printed JSON dump
    const minText = minGet.json.result.content[0].text as string;
    expect(minText.split("\n").length).toBeLessThanOrEqual(2);
    expect(minText).not.toContain('{\n  "');
    expect(minGet.json.result.structuredContent.askId).toBe(askIds[0]);
    expect(minGet.json.result.structuredContent.status).toBe("answered");
    expect(minGet.json.result.structuredContent.handling).toBe("action_required");
    expect(minGet.json.result.structuredContent.summary).toBeUndefined();
    const mcpGetCompression = 1 - minGet.bytes / fullGet.bytes;
    expect(mcpGetCompression).toBeGreaterThanOrEqual(0.75);

    // Explicit fields returns only requested fields and concise text
    expect(Object.keys(fieldsGet.json.result.structuredContent).sort()).toEqual(["answeredAt", "answers", "handling", "id", "note", "status"]);
    expect((fieldsGet.json.result.content[0].text as string)).not.toContain('{\n  "');

    // list_asks minimal eliminates triple duplication and cuts wire size substantially
    const fullList = await mcpCall(app, "tools/call", { name: "list_asks", arguments: { status: "all", limit: 20 } });
    const minList = await mcpCall(app, "tools/call", { name: "list_asks", arguments: { status: "all", limit: 20, view: "minimal" } });
    const minListText = minList.json.result.content[0].text as string;
    expect(minListText.split("\n").length).toBeLessThanOrEqual(2);
    expect(minListText).not.toContain('{\n  "');
    expect(minList.json.result.structuredContent.asks).toHaveLength(6);
    const mcpListCompression = 1 - minList.bytes / fullList.bytes;
    expect(mcpListCompression).toBeGreaterThanOrEqual(0.6);

    // Invalid view / fields -> JSON-RPC -32602
    const badView = await mcpCall(app, "tools/call", { name: "get_answer", arguments: { askId: askIds[0], view: "tiny" } });
    expect(badView.json.error.code).toBe(-32602);
    const badFields = await mcpCall(app, "tools/call", { name: "list_asks", arguments: { fields: ["notAField"] } });
    expect(badFields.json.error.code).toBe(-32602);
  });
});

// ---------------------------------------------------------------------------
// U13-2: wake: "none" / onSelect: "done", safety guards, readBackAt, watchAgent skip
// ---------------------------------------------------------------------------

describe("U13-2: zero-token wake: none / onSelect: done, safety guards & readBackAt", () => {
  test("parsePlainOption recognizes 自動完了/Auto-done and 起こさない/No-wake", () => {
    expect(parsePlainOption("問題なし ／ 自動完了")).toMatchObject({ wake: "none", onSelect: "done" });
    expect(parsePlainOption("Done ／ Auto-done")).toMatchObject({ wake: "none", onSelect: "done" });
    expect(parsePlainOption("了解のみ ／ 起こさない")).toMatchObject({ wake: "none" });
    expect(parsePlainOption("Ack only ／ No-wake")).toMatchObject({ wake: "none" });
  });

  test("wake: none + onSelect: done settles as record_only with 1-line history receipt and tracks readBackAt", async () => {
    const dir = makeTmpDir("swipedeck-u13-wake-");
    cleanupDirs.push(dir);
    let clock = 1_766_200_000_000;
    const { app } = makeApp({ dir, metricsNow: () => clock });

    const created = await inboxReq(app, "POST", "/api/inbox/asks", {
      agent: "OpsBot",
      title: "完了報告の確認",
      question: "この内容で完了にしてよいですか？",
      options: [
        { label: "問題なし・完了にする", wake: "none", onSelect: "done", reversible: true },
        { label: "修正を依頼する", wake: "immediate", reversible: true },
      ],
      recommended: 0,
    });
    expect(created.status).toBe(201);
    const askId = created.json.id as string;
    expect(created.json.ask.questions[0].options[0].wake).toBe("none");
    expect(created.json.ask.questions[0].options[0].onSelect).toBe("done");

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
    expect(decided.json.message).toContain("AI 起床なし");
    expect(resolvedEvents).toEqual([{ type: "ask_resolved", handling: "record_only" }]);

    // History exposes 1-line completion summary, handling: "record_only", and readBackAt: null before read
    const histBefore = (await browserGet(app, "/api/history?limit=10")).json as HistoryResponse;
    expect(histBefore.items).toHaveLength(1);
    expect(histBefore.items[0]!.handling).toBe("record_only");
    expect(histBefore.items[0]!.readBackAt).toBeNull();
    expect(histBefore.items[0]!.summary).toContain("✓ 問題なし・完了にする（完了・AI起床なし）");

    // Agent reads back via get_answer -> readBackAt is recorded
    clock += 5_000;
    const readRes = await inboxReq(app, "GET", `/api/inbox/asks/${askId}?view=minimal`);
    expect(readRes.status).toBe(200);
    expect(readRes.json.ask.handling).toBe("record_only");
    expect(readRes.json.ask.readBackAt).toBe(clock);

    // Subsequent read does not overwrite readBackAt
    const firstReadAt = clock;
    clock += 10_000;
    const readRes2 = await inboxReq(app, "GET", `/api/inbox/asks/${askId}?view=minimal`);
    expect(readRes2.json.ask.readBackAt).toBe(firstReadAt);

    // History reflects persisted readBackAt
    const histAfter = (await browserGet(app, "/api/history?limit=10")).json as HistoryResponse;
    expect(histAfter.items[0]!.readBackAt).toBe(firstReadAt);
  });

  test("safety guard: owner note, comment, and clarify ALWAYS force handling: action_required even on wake: none options", async () => {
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

    // 1) Owner adds a note ("ひとこと") -> forced action_required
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
    expect((await inboxReq(app, "GET", `/api/inbox/asks/${a1.id}?view=minimal`)).json.ask.handling).toBe("action_required");

    // 2) Owner sends a comment -> forced action_required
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
    expect((await inboxReq(app, "GET", `/api/inbox/asks/${a2.id}?view=minimal`)).json.ask.handling).toBe("action_required");

    // 3) Owner requests clarify ("分からん") -> forced action_required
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
    expect((await inboxReq(app, "GET", `/api/inbox/asks/${a3.id}?view=minimal`)).json.ask.handling).toBe("action_required");

    // 4) Multi-question: Q1 wake: none + Q2 free-text comment -> forced action_required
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

    // 5) Invalid wake / onSelect values are rejected with 400
    const badWake = await inboxReq(app, "POST", "/api/inbox/asks", {
      agent: "OpsBot",
      title: "Bad wake",
      options: [{ label: "A", wake: "never" }],
    });
    expect(badWake.status).toBe(400);
    const badOnSelect = await inboxReq(app, "POST", "/api/inbox/asks", {
      agent: "OpsBot",
      title: "Bad onSelect",
      options: [{ label: "A", onSelect: "archive" }],
    });
    expect(badOnSelect.status).toBe(400);
  });

  test("Orca wake: none choice skips chatUnread.watchAgent hook", async () => {
    const dir = makeTmpDir("swipedeck-u13-orca-watch-");
    cleanupDirs.push(dir);
    const watchedAgents: string[] = [];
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
      if (cmd === "orchestration send") return { code: 0, stdout: "{}", stderr: "" };
      return { code: 0, stdout: JSON.stringify({ ok: true, result: { chats: [] } }), stderr: "" };
    };

    const { app } = makeApp({ dir, runner });
    const origWatch = app.chatUnread.watchAgent.bind(app.chatUnread);
    app.chatUnread.watchAgent = (agent: string, since?: number) => {
      watchedAgents.push(agent);
      return origWatch(agent, since);
    };

    const q = await app.providerRegistry.fetchQueue();
    const orcaCard = q.cards.find((c) => c.id === "orca:OpsBot:12")!;
    expect(orcaCard.choices.right?.wake).toBe("none");
    expect(orcaCard.choices.right?.onSelect).toBe("done");

    const dec = await browserPost(app, "/api/decide", {
      cardId: orcaCard.id,
      botName: "OpsBot",
      itemNumber: 12,
      direction: "right",
      mode: "live",
      confirmLive: true,
    });
    expect(dec.status).toBe(200);
    expect(dec.json.handling).toBe("record_only");
    // watchAgent was NOT triggered for the record_only settlement
    expect(watchedAgents).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// U13-1: Zero-secret telemetry JSONL (0600, rotation, no secrets) & API
// ---------------------------------------------------------------------------

describe("U13-1: metrics-events.jsonl (0600, zero-secret, rotation) & GET /api/inbox/metrics", () => {
  test("logs card_created, card_settled, delivery_dispatched, inbox_poll with 0600 mode and ZERO body/path/token leaks", async () => {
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

    // Ask 1: normal action_required ask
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

    // Poll while pending -> miss
    const missPoll = await inboxReq(app, "GET", `/api/inbox/asks/${cr1.json.id}?view=minimal`);
    expect(missPoll.status).toBe(200);

    // Settle ask 1 with secret note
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

    // Poll settled ask 1 -> hit + delivery_dispatched
    now += 3_000;
    await inboxReq(app, "GET", `/api/inbox/asks/${cr1.json.id}?view=minimal`);

    // Ask 2 & Ask 3: record_only asks (wake: none)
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

    // Read back only Ask 2 (Ask 3 remains unread) -> recordOnly.readBackRate should be 0.5
    now += 4_000;
    await inboxReq(app, "GET", `/api/inbox/asks/${cr2.json.id}?view=minimal`);
    // Reading Ask 2 a second time must NOT double-count readBack
    await inboxReq(app, "GET", `/api/inbox/asks/${cr2.json.id}?view=minimal`);

    // File permissions must be 0600
    const mode = statSync(metricsFile).mode & 0o777;
    expect(mode).toBe(0o600);

    // Zero-secret check on raw JSONL file
    const rawLog = readFileSync(metricsFile, "utf8");
    for (const forbidden of [SECRET_TITLE, SECRET_CONTEXT, SECRET_OPTION, SECRET_NOTE, SECRET_PATH, TOKEN]) {
      expect(rawLog).not.toContain(forbidden);
    }
    const eventTypes = new Set(rawLog.trim().split("\n").map((l) => (JSON.parse(l) as { type: string }).type));
    expect(eventTypes.has("card_created")).toBe(true);
    expect(eventTypes.has("card_settled")).toBe(true);
    expect(eventTypes.has("delivery_dispatched")).toBe(true);
    expect(eventTypes.has("inbox_poll")).toBe(true);

    // Auth & validation on GET /api/inbox/metrics
    expect((await inboxReq(app, "GET", "/api/inbox/metrics", undefined, null)).status).toBe(401);
    expect((await inboxReq(app, "POST", "/api/inbox/metrics", {})).status).toBe(405);
    expect((await inboxReq(app, "GET", "/api/inbox/metrics?window=30d")).status).toBe(400);

    // Verify aggregated metrics across all agents
    const mAll = await inboxReq(app, "GET", "/api/inbox/metrics?window=7d");
    expect(mAll.status).toBe(200);
    expect(mAll.json.ok).toBe(true);
    expect(mAll.json.counts.created).toBe(3);
    expect(mAll.json.counts.settled).toBe(3);
    expect(mAll.json.settledByKind.answered).toBe(3);
    expect(mAll.json.settledByHandling).toEqual({ action_required: 1, record_only: 2 });
    expect(mAll.json.deliveryByMode).toEqual({ immediate: 1, batched: 0, none: 2 });
    expect(mAll.json.polling.total).toBe(4);
    expect(mAll.json.polling.misses).toBe(1);
    expect(mAll.json.polling.hits).toBe(3);
    expect(mAll.json.polling.missRate).toBe(0.25);
    expect(mAll.json.recordOnly).toEqual({ total: 2, readBack: 1, readBackRate: 0.5 });
    expect(mAll.json.payloadBytes.pollAvg).toBeGreaterThan(0);
    expect(mAll.json.payloadBytes.pollP50).toBeGreaterThan(0);
    expect(mAll.json.payloadBytes.pollP90).toBeGreaterThan(0);

    // Agent filter
    const mBeta = await inboxReq(app, "GET", "/api/inbox/metrics?window=7d&agent=BetaAgent");
    expect(mBeta.json.counts.created).toBe(2);
    expect(mBeta.json.recordOnly).toEqual({ total: 2, readBack: 1, readBackRate: 0.5 });

    // Read Ask 3 via list_asks -> readBackRate rises to 1.0
    await inboxReq(app, "GET", "/api/inbox/asks?status=answered&agent=BetaAgent&view=minimal");
    const mBetaAfter = await inboxReq(app, "GET", "/api/inbox/metrics?window=all&agent=BetaAgent");
    expect(mBetaAfter.json.recordOnly).toEqual({ total: 2, readBack: 2, readBackRate: 1 });

    // Window 7d excludes events older than 7 days while window=all includes them
    now += 8 * 24 * 3600_000;
    const mExpired7d = await inboxReq(app, "GET", "/api/inbox/metrics?window=7d");
    const mStillAll = await inboxReq(app, "GET", "/api/inbox/metrics?window=all");
    expect(mExpired7d.json.counts.created).toBe(0);
    expect(mStillAll.json.counts.created).toBe(3);
  });

  test("MetricsStore rotates metrics-events.jsonl when exceeding maxBytes and refuses symlinks", () => {
    const dir = makeTmpDir("swipedeck-u13-rot-");
    cleanupDirs.push(dir);
    const metricsFile = join(dir, "metrics-events.jsonl");
    const store = new MetricsStore({ path: metricsFile, maxBytes: 1200, maxEvents: 50 });

    for (let i = 0; i < 40; i++) {
      store.recordInboxPoll({
        agent: "RotateBot",
        tool: "get_answer",
        hit: i % 2 === 0,
        responseBytes: 150 + i,
        at: 1_766_200_000_000 + i * 1000,
      });
    }

    const st = statSync(metricsFile);
    expect(st.mode & 0o777).toBe(0o600);
    expect(st.size).toBeLessThanOrEqual(1200);
    expect(store.size).toBeGreaterThan(0);
    expect(store.size).toBeLessThan(40);

    // Reload from disk preserves rotated events
    const reloaded = new MetricsStore({ path: metricsFile, maxBytes: 1200, maxEvents: 50 });
    expect(reloaded.size).toBe(store.size);

    // Symlink path is refused (never overwrites target)
    const linkPath = join(dir, "symlink-metrics.jsonl");
    symlinkSync(metricsFile, linkPath);
    const symStore = new MetricsStore({ path: linkPath });
    symStore.recordInboxPoll({ agent: "LinkBot", tool: "get_answer", hit: false, responseBytes: 99 });
    expect(readFileSync(metricsFile, "utf8")).not.toContain("LinkBot");
  });
});
