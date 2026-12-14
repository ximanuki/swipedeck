import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { HistoryStore } from "../../src/server/history";
import {
  HISTORY_ID_RE,
  isValidHistoryId,
  isValidOrcaItemNumber,
  sanitizeSnapshot,
  SNAPSHOT_LINKS_MAX,
  SNAPSHOT_OPTIONS_MAX,
  SNAPSHOT_ORIGINAL_MAX,
  SNAPSHOT_PROMPT_MAX,
} from "../../src/server/history-detail";
import { createApp, type App } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import type { HistoryDetailResponse, HistoryRecord, HistoryResponse } from "../../src/shared/types";
import { installMiniDom } from "./helpers/mini-dom";

const HOST = "127.0.0.1:4177";
const ORIGIN = `http://${HOST}`;
const INBOX_TOKEN = "t".repeat(40);
const tmpRoots: string[] = [];

function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "sd-hist-detail-"));
  tmpRoots.push(dir);
  return dir;
}

afterAll(() => {
  for (const d of tmpRoots) rmSync(d, { recursive: true, force: true });
});

function orcaOk(result: unknown) {
  return { code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" };
}

function get(app: App, path: string, headers: Record<string, string> = {}) {
  return app.fetch(new Request(`${ORIGIN}${path}`, { headers: { host: HOST, ...headers } }));
}

function post(app: App, path: string, body: unknown, headers: Record<string, string> = {}) {
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: {
        host: HOST,
        origin: ORIGIN,
        "content-type": "application/json",
        "x-swipedeck-token": app.token,
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );
}

function postInbox(app: App, body: unknown) {
  return app.fetch(
    new Request(`${ORIGIN}/api/inbox/asks`, {
      method: "POST",
      headers: {
        host: HOST,
        "content-type": "application/json",
        authorization: `Bearer ${INBOX_TOKEN}`,
      },
      body: JSON.stringify(body),
    }),
  );
}

function makeOrcaMock(opts: {
  itemNumber?: number;
  title?: string;
  original?: string;
  doneMeans?: string;
  multiQuestion?: boolean;
  onShow?: (args: string[]) => { code: number; stdout: string; stderr: string; timedOut?: boolean } | Promise<{ code: number; stdout: string; stderr: string; timedOut?: boolean }>;
} = {}): { runner: Runner; calls: string[][] } {
  const itemNumber = opts.itemNumber ?? 42;
  const title = opts.title ?? "Deploy release checklist";
  const original = opts.original ?? "## 変更概要\n\n- **本番リリース** の確認\n- 参照: [仕様メモ](item:108)\n\n| 項目 | 状態 |\n| --- | --- |\n| テスト | PASS |";
  const doneMeans = opts.doneMeans ?? "本番タグ作成と通知完了";
  const calls: string[][] = [];

  const questions = opts.multiQuestion
    ? [
        {
          prompt: "配信チャンネルを選んでください",
          options: [
            { label: "段階配信（10%）", detail: "起きること: 10% のユーザーへ先行公開 ／ 戻せる" },
            { label: "即時全配信", detail: "起きること: 全員へ即時公開 ／ 戻せる" },
          ],
          recommended: 0,
        },
        {
          prompt: "リリースノートを公開しますか？",
          options: [
            { label: "同時に公開", detail: "公開ノートを自動投稿" },
            { label: "あとで手動公開", detail: "下書き保存のみ" },
          ],
          recommended: 0,
        },
      ]
    : [
        {
          prompt: "どちらの配信方式で進めますか？",
          options: [
            { label: "段階ロールアウト", detail: "起きること: 10% から開始 ／ 戻せる" },
            { label: "一括切替", detail: "起きること: 全トラフィック切替 ／ 戻せる" },
            { label: "今回は保留", detail: "起きること: 明日に延期 ／ 戻せる" },
          ],
          recommended: 0,
        },
      ];

  const runner: Runner = async (args) => {
    calls.push(args);
    if (args[0] === "bot" && args[1] === "list") {
      return orcaOk({ bots: [{ id: "bot-1", name: "ReleaseBot", paused: false, chats: { count: 1 } }] });
    }
    if (args[0] === "bot" && args[1] === "item" && args[2] === "list") {
      return orcaOk({
        items: [{ number: itemNumber, owner: { name: "ReleaseBot" }, title, status: "needs_you" }],
        counts: { needs_you: 1, in_progress: 0 },
      });
    }
    if (args[0] === "bot" && args[1] === "item" && args[2] === "show") {
      if (opts.onShow) return opts.onShow(args);
      return orcaOk({
        item: {
          number: itemNumber,
          owner: { name: "ReleaseBot" },
          title,
          description: "Fallback item description",
          doneMeans,
          status: "needs_you",
          links: [
            { kind: "doc", title: "Release Runbook", url: "https://example.com/runbook" },
            { kind: "bad", title: "XSS Link", url: "javascript:alert(1)" },
          ],
        },
        events: [
          {
            id: "ev-ask-1",
            kind: "comment",
            at: 1_700_000_000_000,
            actor: { kind: "bot", botId: "bot-1" },
            data: { ask: { context: original, questions } },
          },
        ],
      });
    }
    if (args[0] === "orchestration" && args[1] === "send") {
      return { code: 0, stdout: "sent", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `unexpected args: ${args.join(" ")}` };
  };

  return { runner, calls };
}

function makeApp(tmp: string, opts: { runner?: Runner; historyPath?: string | null; providers?: "all" | "orca" | "inbox" } = {}): App {
  return createApp({
    runner: opts.runner,
    providers: opts.providers ?? "all",
    liveEnabled: true,
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
    lexiconPath: join(tmp, "LEXICON.md"),
    inboxToken: INBOX_TOKEN,
    inboxStorePath: join(tmp, "inbox.json"),
    historyStorePath: opts.historyPath === undefined ? join(tmp, "history.json") : opts.historyPath,
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });
}

describe("Item #372: Snapshot validation, caps, and ID guards", () => {
  test("validates history IDs and Orca item numbers strictly", () => {
    expect(HISTORY_ID_RE.test("orca:a1b2c3d4e5f60718")).toBe(true);
    expect(isValidHistoryId("orca:a1b2c3d4e5f60718")).toBe(true);
    expect(isValidHistoryId("inbox:0123456789abcdef01234567")).toBe(true);
    expect(isValidHistoryId("legacy-row_1.2")).toBe(true);

    for (const bad of ["", "..", "orca:../etc", "-leading", "has space", "a/b", "a;rm", "a$(id)", "x".repeat(129)]) {
      expect(isValidHistoryId(bad)).toBe(false);
    }

    expect(isValidOrcaItemNumber(1)).toBe(true);
    expect(isValidOrcaItemNumber(1_000_000)).toBe(true);
    for (const bad of [0, -1, 1.5, 1_000_001, NaN, Infinity, "42", null, undefined]) {
      expect(isValidOrcaItemNumber(bad)).toBe(false);
    }
  });

  test("sanitizeSnapshot enforces all length/count caps and strips non-http(s) links", () => {
    const huge = sanitizeSnapshot({
      question: "Q".repeat(SNAPSHOT_PROMPT_MAX + 500),
      original: "O".repeat(SNAPSHOT_ORIGINAL_MAX + 1000),
      doneMeans: "D".repeat(SNAPSHOT_PROMPT_MAX + 500),
      note: "N".repeat(SNAPSHOT_PROMPT_MAX + 500),
      options: Array.from({ length: SNAPSHOT_OPTIONS_MAX + 5 }, (_, i) => ({
        label: `Option ${i} ${"L".repeat(400)}`,
        description: "desc ".repeat(300),
        recommended: i === 0,
        selected: i === 1,
      })),
      links: [
        { label: "Bad JS", url: "javascript:alert(1)" },
        { label: "Bad Data", url: "data:text/html,<script>alert(1)</script>" },
        { label: "Bad File", url: "file:///etc/passwd" },
        { label: "Bad Creds", url: "https://user:pass@example.com/secret" },
        ...Array.from({ length: SNAPSHOT_LINKS_MAX + 3 }, (_, i) => ({
          label: `Doc ${i}`,
          url: `https://example.com/doc-${i}`,
        })),
      ],
    });
    expect(huge).toBeDefined();
    expect(huge!.question!.length).toBeLessThanOrEqual(SNAPSHOT_PROMPT_MAX);
    expect(huge!.original!.length).toBeLessThanOrEqual(SNAPSHOT_ORIGINAL_MAX);
    expect(huge!.doneMeans!.length).toBeLessThanOrEqual(SNAPSHOT_PROMPT_MAX);
    expect(huge!.note!.length).toBeLessThanOrEqual(SNAPSHOT_PROMPT_MAX);
    expect(huge!.options!.length).toBe(SNAPSHOT_OPTIONS_MAX);
    expect(huge!.options![0]!.label.length).toBeLessThanOrEqual(300);
    expect(huge!.options![0]!.description!.length).toBeLessThanOrEqual(1000);
    expect(huge!.options![0]!.recommended).toBe(true);
    expect(huge!.options![1]!.selected).toBe(true);
    expect(huge!.links!.length).toBe(SNAPSHOT_LINKS_MAX);
    expect(huge!.links!.every((l) => l.url.startsWith("https://example.com/doc-"))).toBe(true);
  });
});

describe("Item #372: Snapshot persistence across Orca & Inbox (decide / clarify / comment)", () => {
  test("Orca decide persists snapshot to history.json, strips it from GET /api/history, and returns it via GET /api/history/:id", async () => {
    const tmp = makeTmp();
    const { runner } = makeOrcaMock({ itemNumber: 77 });
    const app = makeApp(tmp, { runner });

    const qRes = await get(app, "/api/queue");
    expect(qRes.status).toBe(200);

    const decRes = await post(app, "/api/decide", {
      cardId: "orca:ReleaseBot:77",
      botName: "ReleaseBot",
      itemNumber: 77,
      direction: "right",
      mode: "live",
      confirmLive: true,
      note: "ログ監視も同時にお願いします",
    });
    expect(decRes.status).toBe(200);

    // Persisted file contains snapshot
    const disk = JSON.parse(readFileSync(join(tmp, "history.json"), "utf8")) as { items: HistoryRecord[] };
    expect(disk.items.length).toBe(1);
    expect(disk.items[0]!.snapshot?.original).toContain("## 変更概要");
    expect(disk.items[0]!.snapshot?.options?.find((o) => o.selected)?.label).toBe("段階ロールアウト");
    expect(disk.items[0]!.snapshot?.note).toBe("ログ監視も同時にお願いします");
    expect(disk.items[0]!.snapshot?.links).toEqual([{ label: "Release Runbook", url: "https://example.com/runbook" }]);

    // List endpoint is lightweight (no snapshot body, hasDetail: true)
    const listRes = await get(app, "/api/history");
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as HistoryResponse;
    expect(listData.items.length).toBe(1);
    expect(listData.items[0]!.snapshot).toBeUndefined();
    expect(listData.items[0]!.hasDetail).toBe(true);

    // Detail endpoint returns full snapshot
    const id = listData.items[0]!.id;
    const detRes = await get(app, `/api/history/${encodeURIComponent(id)}`);
    expect(detRes.status).toBe(200);
    const det = (await detRes.json()) as HistoryDetailResponse;
    expect(det.ok).toBe(true);
    expect(det.detailSource).toBe("snapshot");
    expect(det.snapshot?.question).toBe("どちらの配信方式で進めますか？");
    expect(det.snapshot?.original).toContain("[仕様メモ](item:108)");
    expect(det.snapshot?.doneMeans).toBe("本番タグ作成と通知完了");
    expect(det.snapshot?.options?.length).toBe(3);
    expect(det.snapshot?.options?.[0]?.selected).toBe(true);
    expect(det.snapshot?.options?.[0]?.recommended).toBe(true);
    expect(det.snapshot?.options?.[1]?.selected).toBeUndefined();
    expect(det.snapshot?.note).toBe("ログ監視も同時にお願いします");
  });

  test("Orca multi-question decide, clarify, and comment all persist snapshots", async () => {
    const tmp = makeTmp();

    // 1. Multi-question decide
    const mock1 = makeOrcaMock({ itemNumber: 81, multiQuestion: true });
    const app1 = makeApp(tmp, { runner: mock1.runner, historyPath: join(tmp, "h1.json") });
    await get(app1, "/api/queue");
    const d1 = await post(app1, "/api/decide", {
      cardId: "orca:ReleaseBot:81",
      botName: "ReleaseBot",
      itemNumber: 81,
      answers: [
        { q: 0, dir: "left" },
        { q: 1, comment: "明日朝に公開して" },
      ],
      mode: "live",
      confirmLive: true,
    });
    expect(d1.status).toBe(200);
    const h1 = ((await (await get(app1, "/api/history")).json()) as HistoryResponse).items[0]!;
    const det1 = (await (await get(app1, `/api/history/${encodeURIComponent(h1.id)}`)).json()) as HistoryDetailResponse;
    expect(det1.detailSource).toBe("snapshot");
    expect(det1.snapshot?.questions?.length).toBe(2);
    expect(det1.snapshot?.questions?.[0]?.options?.find((o) => o.selected)?.label).toBe("即時全配信");
    expect(det1.snapshot?.questions?.[1]?.answer).toBe("[コメント] 明日朝に公開して");

    // 2. Clarify
    const mock2 = makeOrcaMock({ itemNumber: 82 });
    const app2 = makeApp(tmp, { runner: mock2.runner, historyPath: join(tmp, "h2.json") });
    await get(app2, "/api/queue");
    const c2 = await post(app2, "/api/clarify", {
      cardId: "orca:ReleaseBot:82",
      botName: "ReleaseBot",
      itemNumber: 82,
      mode: "live",
      confirmLive: true,
      reason: "consequence",
      note: "ダウンタイムの有無を教えてください",
    });
    expect(c2.status).toBe(200);
    const h2 = ((await (await get(app2, "/api/history")).json()) as HistoryResponse).items[0]!;
    const det2 = (await (await get(app2, `/api/history/${encodeURIComponent(h2.id)}`)).json()) as HistoryDetailResponse;
    expect(det2.detailSource).toBe("snapshot");
    expect(det2.snapshot?.note).toBe("ダウンタイムの有無を教えてください");
    expect(det2.snapshot?.original).toContain("## 変更概要");

    // 3. Comment
    const mock3 = makeOrcaMock({ itemNumber: 83 });
    const app3 = makeApp(tmp, { runner: mock3.runner, historyPath: join(tmp, "h3.json") });
    await get(app3, "/api/queue");
    const m3 = await post(app3, "/api/comment", {
      cardId: "orca:ReleaseBot:83",
      botName: "ReleaseBot",
      itemNumber: 83,
      mode: "live",
      confirmLive: true,
      text: "テストログも貼ってください",
      chips: ["急ぎで"],
    });
    expect(m3.status).toBe(200);
    const h3 = ((await (await get(app3, "/api/history")).json()) as HistoryResponse).items[0]!;
    const det3 = (await (await get(app3, `/api/history/${encodeURIComponent(h3.id)}`)).json()) as HistoryDetailResponse;
    expect(det3.detailSource).toBe("snapshot");
    expect(det3.snapshot?.note).toBe("急ぎで / テストログも貼ってください");
    expect(det3.snapshot?.options?.length).toBe(3);
  });

  test("Inbox decide / clarify / comment persist snapshot and survive restart", async () => {
    const tmp = makeTmp();
    const app = makeApp(tmp, { providers: "inbox" });

    // Create 3 inbox asks
    const askA = (await (await postInbox(app, {
      agent: "CodeAgent",
      title: "Select migration strategy",
      context: "## Migration\n\nUse `zero-downtime` blue-green swap.",
      doneMeans: "All tables migrated",
      question: "Which strategy?",
      options: [
        { label: "Blue-Green", detail: "Zero downtime" },
        { label: "Maintenance window", detail: "5 min pause" },
      ],
      recommended: 0,
      links: [{ title: "Migration Plan", url: "https://example.com/migration" }],
    })).json()) as { cardId: string; itemNumber: number; id: string };

    const askB = (await (await postInbox(app, {
      agent: "CodeAgent",
      title: "Clarify caching TTL",
      context: "TTL is currently `300s`.",
      question: "Keep 300s?",
      options: [{ label: "Yes" }, { label: "No" }],
    })).json()) as { cardId: string; itemNumber: number; id: string };

    const askC = (await (await postInbox(app, {
      agent: "CodeAgent",
      title: "Review API shape",
      context: "Endpoint `/api/v2/items` returns paged JSON.",
      question: "Approve?",
      options: [{ label: "Approve" }, { label: "Revise" }],
    })).json()) as { cardId: string; itemNumber: number; id: string };

    expect((await post(app, "/api/decide", { cardId: askA.cardId, botName: "CodeAgent", itemNumber: askA.itemNumber, direction: "right", mode: "live", confirmLive: true, note: "Go ahead" })).status).toBe(200);
    expect((await post(app, "/api/clarify", { cardId: askB.cardId, botName: "CodeAgent", itemNumber: askB.itemNumber, mode: "live", confirmLive: true, reason: "context", note: "What is hit rate?" })).status).toBe(200);
    expect((await post(app, "/api/comment", { cardId: askC.cardId, botName: "CodeAgent", itemNumber: askC.itemNumber, mode: "live", confirmLive: true, text: "Add cursor field", chips: [] })).status).toBe(200);

    // Reload a fresh app from disk to prove persistence
    const app2 = makeApp(tmp, { providers: "inbox" });
    const detA = (await (await get(app2, `/api/history/${encodeURIComponent(`inbox:${askA.id}`)}`)).json()) as HistoryDetailResponse;
    expect(detA.detailSource).toBe("snapshot");
    expect(detA.snapshot?.original).toContain("`zero-downtime`");
    expect(detA.snapshot?.options?.find((o) => o.selected)?.label).toBe("Blue-Green");
    expect(detA.snapshot?.note).toBe("Go ahead");
    expect(detA.snapshot?.links).toEqual([{ label: "Migration Plan", url: "https://example.com/migration" }]);

    const detB = (await (await get(app2, `/api/history/${encodeURIComponent(`inbox:${askB.id}`)}`)).json()) as HistoryDetailResponse;
    expect(detB.detailSource).toBe("snapshot");
    expect(detB.snapshot?.note).toBe("What is hit rate?");

    const detC = (await (await get(app2, `/api/history/${encodeURIComponent(`inbox:${askC.id}`)}`)).json()) as HistoryDetailResponse;
    expect(detC.detailSource).toBe("snapshot");
    expect(detC.snapshot?.note).toBe("Add cursor field");
  });
});

describe("Item #372: Legacy history.json compatibility, Orca live lookup, fallbacks, and security", () => {
  test("loads legacy history.json without snapshot and resolves past Orca items via on-demand CLI + cache", async () => {
    const tmp = makeTmp();
    const histPath = join(tmp, "history.json");
    writeFileSync(
      histPath,
      JSON.stringify({
        v: 1,
        items: [
          {
            id: "orca:legacy0001",
            cardId: "orca:OpsBot:310",
            source: "orca",
            agent: "OpsBot",
            itemNumber: 310,
            title: "Production cache policy",
            kind: "decide",
            summary: "段階ロールアウト",
            answeredAt: 1_700_000_010_000,
          },
          {
            id: "inbox:legacy0002",
            cardId: "inbox:deadbeefdeadbeefdeadbeef",
            source: "inbox",
            agent: "OldAgent",
            itemNumber: 9,
            title: "Old inbox ask without snapshot",
            kind: "decide",
            summary: "Approved",
            answeredAt: 1_700_000_005_000,
          },
        ],
      }),
    );

    // Verify HistoryStore loads legacy rows cleanly
    const store = new HistoryStore({ path: histPath });
    expect(store.size).toBe(2);
    expect(store.getById("orca:legacy0001")?.snapshot).toBeUndefined();

    let showCalls = 0;
    const { runner } = makeOrcaMock({
      itemNumber: 310,
      onShow: (args) => {
        showCalls++;
        expect(args).toEqual(["bot", "item", "show", "310", "--json"]);
        return orcaOk({
          item: {
            number: 310,
            owner: { name: "OpsBot" },
            title: "Production cache policy",
            description: "Item description fallback",
            doneMeans: "CDN rules active",
            status: "done",
            links: [{ kind: "pr", title: "PR #310", url: "https://example.com/pr/310" }],
          },
          events: [
            {
              id: "ev-past-ask",
              kind: "comment",
              at: 1_700_000_000_000,
              actor: { kind: "bot", botId: "bot-ops" },
              data: {
                ask: {
                  context: "### キャッシュ方針\n\n- **TTL 60秒** で段階導入\n- 関連: [設計メモ](item:305)",
                  questions: [
                    {
                      prompt: "キャッシュ方針を選んでください",
                      options: [
                        { label: "段階ロールアウト", detail: "10% から確認" },
                        { label: "即時適用", detail: "全リージョン同時" },
                      ],
                      recommended: 0,
                    },
                  ],
                },
              },
            },
          ],
        });
      },
    });

    const app = makeApp(tmp, { runner, historyPath: histPath });

    // 1. Legacy Orca row -> on-demand `orca-live`
    const res1 = await get(app, "/api/history/orca%3Alegacy0001");
    expect(res1.status).toBe(200);
    const det1 = (await res1.json()) as HistoryDetailResponse;
    expect(det1.detailSource).toBe("orca-live");
    expect(det1.snapshot?.original).toContain("### キャッシュ方針");
    expect(det1.snapshot?.question).toBe("キャッシュ方針を選んでください");
    expect(det1.snapshot?.options?.find((o) => o.selected)?.label).toBe("段階ロールアウト");
    expect(det1.snapshot?.doneMeans).toBe("CDN rules active");
    expect(det1.snapshot?.links).toEqual([{ label: "PR #310", url: "https://example.com/pr/310" }]);
    expect(showCalls).toBe(1);

    // Second request hits short in-memory cache (no duplicate CLI spawn)
    const res1Cached = await get(app, "/api/history/orca%3Alegacy0001");
    expect(res1Cached.status).toBe(200);
    expect(showCalls).toBe(1);

    // 2. Legacy Inbox row without snapshot -> graceful `summary-only` (never 500)
    const res2 = await get(app, "/api/history/inbox%3Alegacy0002");
    expect(res2.status).toBe(200);
    const det2 = (await res2.json()) as HistoryDetailResponse;
    expect(det2.detailSource).toBe("summary-only");
    expect(det2.snapshot).toBeNull();
    expect(det2.item.summary).toBe("Approved");
  });

  test("Orca CLI failure / timeout / invalid itemNumber gracefully fall back to summary-only without spawning bad args", async () => {
    const tmp = makeTmp();
    const histPath = join(tmp, "history.json");
    writeFileSync(
      histPath,
      JSON.stringify({
        v: 1,
        items: [
          {
            id: "orca:deleteditem",
            cardId: "orca:OpsBot:404",
            source: "orca",
            agent: "OpsBot",
            itemNumber: 404,
            title: "Deleted item",
            kind: "decide",
            summary: "OK",
            answeredAt: 1_700_000_000_000,
          },
          {
            id: "orca:badnum0",
            cardId: "orca:OpsBot:0",
            source: "orca",
            agent: "OpsBot",
            itemNumber: 0,
            title: "Zero itemNumber",
            kind: "decide",
            summary: "OK",
            answeredAt: 1_700_000_000_000,
          },
          {
            id: "orca:badnumneg",
            cardId: "orca:OpsBot:-9",
            source: "orca",
            agent: "OpsBot",
            itemNumber: -9,
            title: "Negative itemNumber",
            kind: "decide",
            summary: "OK",
            answeredAt: 1_700_000_000_000,
          },
          {
            id: "orca:badnumhuge",
            cardId: "orca:OpsBot:99999999",
            source: "orca",
            agent: "OpsBot",
            itemNumber: 99_999_999,
            title: "Huge itemNumber",
            kind: "decide",
            summary: "OK",
            answeredAt: 1_700_000_000_000,
          },
        ],
      }),
    );

    const seenShowArgs: string[][] = [];
    const { runner } = makeOrcaMock({
      onShow: (args) => {
        seenShowArgs.push(args);
        return { code: 1, stdout: "", stderr: "item not found" };
      },
    });
    const app = makeApp(tmp, { runner, historyPath: histPath });

    // Deleted item -> CLI runs once, fails -> 200 summary-only (never 500)
    const r404 = await get(app, "/api/history/orca%3Adeleteditem");
    expect(r404.status).toBe(200);
    expect(((await r404.json()) as HistoryDetailResponse).detailSource).toBe("summary-only");
    expect(seenShowArgs.length).toBe(1);

    // Invalid item numbers -> NEVER invoke runner at all
    for (const badId of ["orca:badnum0", "orca:badnumneg", "orca:badnumhuge"]) {
      const res = await get(app, `/api/history/${encodeURIComponent(badId)}`);
      expect(res.status).toBe(200);
      expect(((await res.json()) as HistoryDetailResponse).detailSource).toBe("summary-only");
    }
    expect(seenShowArgs.length).toBe(1);
  });

  test("rejects malformed IDs (400), unknown IDs (404), non-GET methods (405), and disallowed hosts (403)", async () => {
    const tmp = makeTmp();
    const app = makeApp(tmp, { providers: "inbox" });

    for (const badPath of [
      "/api/history/..%2Fetc%2Fpasswd",
      "/api/history/orca%3A..%3A1",
      "/api/history/foo%3Brm%20-rf",
      "/api/history/a/b",
      `/api/history/${"a".repeat(130)}`,
    ]) {
      const res = await get(app, badPath);
      expect(res.status).toBe(400);
    }

    const notFound = await get(app, "/api/history/orca%3Anonexistent123");
    expect(notFound.status).toBe(404);

    const wrongMethod = await post(app, "/api/history/orca%3Anonexistent123", {});
    expect(wrongMethod.status).toBe(405);

    const badHost = await get(app, "/api/history/orca%3Anonexistent123", { host: "evil.example:4177" });
    expect(badHost.status).toBe(403);
  });
});

describe("Item #372: Client History Detail DOM renderer (XSS safety + shared Markdown)", () => {
  test("renders selected badge, Markdown structures, neutralizes XSS, and renders summary-only fallback", async () => {
    const dom = installMiniDom({ language: "ja-JP" });
    try {
      const { setLocale, resetLocaleForTests } = await import("../../src/client/i18n");
      const { renderHistoryDetailBody } = await import("../../src/client/history-detail");
      resetLocaleForTests();
      setLocale("ja", { persist: false });

      const container = dom.document.createElement("div") as unknown as HTMLElement;
      const rec: HistoryRecord = {
        id: "orca:abc123",
        cardId: "orca:BuildBot:55",
        source: "orca",
        agent: "BuildBot",
        itemNumber: 55,
        title: "Security review",
        kind: "decide",
        summary: "承認",
        answeredAt: 1_700_000_000_000,
      };

      renderHistoryDetailBody(container, {
        record: rec,
        status: "ready",
        detailSource: "snapshot",
        snapshot: {
          question: "変更を承認しますか？",
          options: [
            { label: "承認", description: "マージを実行", recommended: true, selected: true },
            { label: "差し戻し", description: "修正を依頼" },
          ],
          original: "## 確認事項\n\n- **重要**: `<script>alert(1)</script>`\n- [参照](item:55)\n- [悪性](javascript:alert(1))\n- <img src=x onerror=alert(1)>",
          links: [
            { label: "Safe", url: "https://example.com/ok" },
            { label: "Evil", url: "javascript:alert(1)" },
          ],
        },
      });

      expect(container.querySelector('[data-testid="history-detail-selected-badge"]')?.textContent).toContain("選択済み");
      expect(container.querySelector(".orig-md-h2")?.textContent).toBe("確認事項");
      expect(container.querySelector(".orig-md-item-id")?.textContent).toBe("#55");
      expect(container.querySelector("script")).toBeNull();
      expect(container.querySelector("img[src='x']")).toBeNull();
      const anchors = [...container.querySelectorAll("a")] as unknown as HTMLAnchorElement[];
      expect(anchors.length).toBe(1);
      expect(anchors[0]!.href).toBe("https://example.com/ok");

      // Summary-only state
      renderHistoryDetailBody(container, {
        record: rec,
        status: "ready",
        detailSource: "summary-only",
        snapshot: null,
      });
      expect(container.querySelector('[data-testid="history-detail-summary-only"]')?.textContent).toContain("元の原文スナップショットが残っていません");
    } finally {
      dom.restore();
    }
  });
});
