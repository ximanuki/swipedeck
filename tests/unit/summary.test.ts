// Unit tests for Unified Summary & Active Work API (`GET /api/summary` + OrcaAdapter.fetchActiveWork).
import { describe, expect, test } from "bun:test";
import { createApp } from "../../src/server/index";
import { OrcaAdapter, type Runner } from "../../src/server/orca-adapter";
import { buildDemoSummary, buildSummary, cleanActiveWorkText, clipSummaryAsk, DEMO_ACTIVE_WORK, stripMarkdownToPlainText, SUMMARY_ASK_MAX } from "../../src/server/summary";
import type { Card, SummaryResponse } from "../../src/shared/types";

const HOST = "http://127.0.0.1:4177";
const INBOX_TOKEN = "summary-test-inbox-token-".padEnd(44, "S");

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: overrides.id ?? "orca:ReleaseBot:1",
    source: overrides.source ?? "live",
    botName: overrides.botName ?? "ReleaseBot",
    itemNumber: overrides.itemNumber ?? 1,
    title: overrides.title ?? "Sample decision",
    gist: overrides.gist ?? "",
    body: overrides.body ?? "",
    doneMeans: overrides.doneMeans ?? "",
    mode: overrides.mode ?? "dynamic",
    question: overrides.question ?? "Proceed?",
    choices: overrides.choices ?? { right: null, left: null, up: null, down: null },
    media: overrides.media ?? [],
    links: overrides.links ?? [],
    status: overrides.status ?? "needs_you",
    kind: overrides.kind ?? "confirm",
    layers: overrides.layers ?? { plain: true, decide: "Decide something", terms: [], original: "" },
    questions: overrides.questions ?? [],
    risk: overrides.risk ?? { irreversible: false, suspected: false },
    ...(overrides.expiresAt !== undefined ? { expiresAt: overrides.expiresAt } : {}),
  };
}

describe("buildSummary & buildDemoSummary", () => {
  test("computes urgentCount across all cards (irreversible or expiring <= 60s), caps topCards at 5, clips ask <= 120", () => {
    const now = 1_700_000_000_000;
    const longAsk = "あ".repeat(160) + "\n\t改行あり";
    const cards: Card[] = [
      makeCard({ id: "orca:BotA:1", botName: "BotA", layers: { plain: true, decide: longAsk, terms: [], original: "" }, risk: { irreversible: true, suspected: false } }),
      makeCard({ id: "inbox:abc123", botName: "Claude Code", expiresAt: now + 60_000 }), // urgent (exact 60s)
      makeCard({ id: "inbox:def456", botName: "Codex", expiresAt: now + 60_001 }), // NOT urgent
      makeCard({ id: "orca:BotB:4", botName: "BotB", expiresAt: now - 5_000 }), // urgent (expired)
      makeCard({ id: "orca:BotC:5", botName: "BotC" }),
      // 6th & 7th cards: excluded from topCards (max 5), still counted in pendingCount & urgentCount
      makeCard({ id: "orca:BotD:6", botName: "BotD", risk: { irreversible: true, suspected: false } }),
      makeCard({ id: "inbox:ghi789", botName: "Cursor", expiresAt: now + 15_000 }),
    ];
    const updatedAtByCardId = new Map<string, number>([["inbox:abc123", now - 12_345]]);
    const activeWork = Array.from({ length: 12 }, (_, i) => ({
      bot: `Worker${i}`,
      itemNumber: i + 1,
      title: `Task ${i + 1}`,
      status: "in_progress" as const,
    }));

    const res = buildSummary({ cards, activeWork, serverTime: now, updatedAtByCardId });
    expect(res.ok).toBe(true);
    expect(res.serverTime).toBe(now);
    expect(res.pendingCount).toBe(7);
    // Urgent: #1 (irreversible), #2 (60s), #4 (expired), #6 (irreversible), #7 (15s) = 5
    expect(res.urgentCount).toBe(5);
    expect(res.topCards).toHaveLength(5);
    expect(res.topCards[0]).toMatchObject({
      id: "orca:BotA:1",
      source: "orca",
      bot: "BotA",
      irreversible: true,
      expiresAt: null,
      updatedAt: now,
    });
    expect(res.topCards[0]!.ask.length).toBeLessThanOrEqual(SUMMARY_ASK_MAX);
    expect(res.topCards[0]!.ask).not.toContain("\n");
    expect(res.topCards[0]!.ask.endsWith("…")).toBe(true);
    expect(res.topCards[1]).toMatchObject({
      id: "inbox:abc123",
      source: "inbox",
      bot: "Claude Code",
      irreversible: false,
      expiresAt: now + 60_000,
      updatedAt: now - 12_345,
    });
    expect(res.activeWork).toHaveLength(8);
  });

  test("pending lists every waiting card, so one more is always visible as new; topCards stays the first five", () => {
    for (const count of [0, 4, 5, 6, 30]) {
      const cards = Array.from({ length: count + 1 }, (_, i) => makeCard({ id: `inbox:${i}`, title: `Card ${i}`, layers: { plain: true, decide: `Ask ${i}`, terms: [], original: "" } }));
      const before = buildSummary({ cards: cards.slice(0, count) });
      const after = buildSummary({ cards });
      const known = new Set(before.pending!.cards.map((c) => c.id));
      expect(after.pending!.cards.filter((c) => !known.has(c.id))).toEqual([{ id: `inbox:${count}`, bot: "ReleaseBot", title: `Card ${count}`, ask: `Ask ${count}` }]);
      expect(after.pending!.complete).toBe(true);
      expect(after.topCards.map((c) => c.id)).toEqual(cards.slice(0, 5).map((c) => c.id));
    }
  });

  test("pending carries what makes a card urgent, and no title or ask when previews are off", () => {
    const cards = [
      makeCard({ id: "orca:A:1", botName: "A", title: "SECRET", layers: { plain: true, decide: "SECRET", terms: [], original: "" }, risk: { irreversible: true, suspected: false } }),
      makeCard({ id: "inbox:2", botName: "B", title: "SECRET", expiresAt: 5_000 }),
    ];
    const { pending } = buildSummary({ cards, showPreview: false, complete: false });
    expect(pending).toEqual({
      cards: [
        { id: "orca:A:1", bot: "A", irreversible: true },
        { id: "inbox:2", bot: "B", expiresAt: 5_000 },
      ],
      complete: false,
    });
  });

  test("a full inbox stays below the 128 KiB older Android apps read, and no id is lost for it", () => {
    const text = "長い題名".repeat(60);
    const make = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        makeCard({ id: `inbox:${i.toString(16).padStart(24, "0")}`, botName: "エージェント名", title: text, layers: { plain: true, decide: text, terms: [], original: "" } }),
      );
    const full = buildSummary({ cards: make(200) });
    expect(Buffer.byteLength(JSON.stringify(full))).toBeLessThan(128 * 1024);
    expect(full.pending!.cards).toHaveLength(200);
    expect(full.pending!.complete).toBe(true);
    // The newest end of the queue keeps its text.
    expect(full.pending!.cards.at(-1)!.title).toStartWith("長い題名");
    expect(full.pending!.cards[0]!.title).toBeUndefined();

    const absurd = buildSummary({ cards: make(5_000) });
    expect(Buffer.byteLength(JSON.stringify(absurd))).toBeLessThan(128 * 1024);
    expect(absurd.pending!.complete).toBe(false);
    expect(absurd.pending!.cards.at(-1)!.id).toBe(`inbox:${(4_999).toString(16).padStart(24, "0")}`);
  });

  test("clipSummaryAsk collapses whitespace and preserves short text", () => {
    expect(clipSummaryAsk("  hello\n\tworld  ")).toBe("hello world");
    expect(clipSummaryAsk("x".repeat(120))).toHaveLength(120);
    expect(clipSummaryAsk("x".repeat(121))).toHaveLength(120);
  });

  test("sanitizes topCards and pending titles with notifyPlainText and 80-code-point clipping", () => {
    const rawTitle = "確認\u202E\n```ts\nSECRET_TOKEN\n```\n![図](https://example.invalid/signed.png?sig=SECRET) " + "あ".repeat(100);
    const res = buildSummary({
      cards: [makeCard({ id: "inbox:clean1", title: rawTitle })],
      showPreview: true,
    });
    const title = res.topCards[0]!.title;
    expect(title).not.toContain("\u202E");
    expect(title).not.toContain("SECRET_TOKEN");
    expect(title).not.toContain("SECRET");
    expect(title).toContain("（コード）");
    expect(title).toContain("（画像）");
    expect(Array.from(title).length).toBeLessThanOrEqual(80);
    expect(res.pending!.cards[0]!.title).toBe(title);
  });

  test("stripMarkdownToPlainText & cleanActiveWorkText normalize Markdown-heavy descriptions into plain single-paragraph text", () => {
    const raw = [
      "## Queue Zero スクロール修正 (#189)",
      "",
      "**背景**: `.queue-zero` に `justify-content: center` があり、__上部クリップ__が発生。",
      "- `src/client/styles/08-overlays.css` を更新",
      "* `.qz-inner` に `margin: auto 0` を適用",
      "+ [設計メモ](https://example.com/spec) と `active_work_detail` を検証",
      "> 補足: 単一アンダースコアの `in_progress` は維持",
    ].join("\n");

    const plain = stripMarkdownToPlainText(raw);
    expect(plain).not.toContain("##");
    expect(plain).not.toContain("**");
    expect(plain).not.toContain("__");
    expect(plain).not.toContain("`");
    expect(plain).not.toContain("\n");
    expect(plain).toContain("Queue Zero スクロール修正 (#189)");
    expect(plain).toContain("背景: .queue-zero に justify-content: center があり、上部クリップが発生。");
    expect(plain).toContain("src/client/styles/08-overlays.css を更新");
    expect(plain).toContain(".qz-inner に margin: auto 0 を適用");
    expect(plain).toContain("設計メモ と active_work_detail を検証");
    expect(plain).toContain("補足: 単一アンダースコアの in_progress は維持");

    const clipped = cleanActiveWorkText(raw, 60);
    expect(clipped.length).toBeLessThanOrEqual(60);
    expect(clipped.endsWith("…")).toBe(true);

    // Marker-only input normalizes to empty string
    expect(stripMarkdownToPlainText("###   \n-  \n**  **\n` `")).toBe("");
  });

  test("buildSummary normalizes Markdown-heavy activeWork[].detail and drops empty normalized details", () => {
    const res = buildSummary({
      cards: [],
      activeWork: [
        {
          bot: "BuildBot",
          itemNumber: 189,
          title: "Fix Queue Zero scroll",
          status: "in_progress",
          detail: "## 概要\n- **Queue Zero** の `.qz-work-detail` を `2行` に統一\n* __完了条件__ を確認",
        },
        {
          bot: "ReleaseBot",
          itemNumber: 190,
          title: "Empty markdown detail",
          status: "running",
          detail: "##   \n- ** **",
        },
      ],
    });
    expect(res.activeWork[0]!.detail).toBe("概要 Queue Zero の .qz-work-detail を 2行 に統一 完了条件 を確認");
    expect("detail" in res.activeWork[1]!).toBe(false);
  });

  test("buildDemoSummary returns demo cards with source 'demo' and 2 synthetic activeWork entries for BuildBot & ReleaseBot", () => {
    const res = buildDemoSummary(1_700_000_000_000);
    expect(res.ok).toBe(true);
    expect(res.pendingCount).toBeGreaterThan(0);
    expect(res.urgentCount).toBeGreaterThanOrEqual(1); // release-93-v2 is irreversible
    expect(res.topCards.length).toBeLessThanOrEqual(5);
    expect(res.topCards.every((c) => c.source === "demo")).toBe(true);
    expect(res.activeWork).toHaveLength(2);
    expect(res.activeWork.map((w) => w.bot)).toEqual(["BuildBot", "ReleaseBot"]);
    expect(DEMO_ACTIVE_WORK).toHaveLength(2);
  });
});

describe("OrcaAdapter.fetchActiveWork", () => {
  test("fetches in-progress items across non-paused bots with TTL cache and graceful fallback on CLI errors", async () => {
    let clock = 10_000;
    let calls = 0;
    const runner: Runner = async (args) => {
      calls++;
      if (args[0] === "bot" && args[1] === "list") {
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            ok: true,
            result: {
              bots: [
                { id: "b1", name: "BuildBot", paused: false },
                { id: "b2", name: "PausedBot", paused: true },
                { id: "b3", name: "BrokenBot", paused: false },
              ],
            },
          }),
        };
      }
      if (args[0] === "bot" && args[1] === "item" && args[2] === "list" && args.includes("in-progress")) {
        const bot = args[args.indexOf("--bot") + 1];
        if (bot === "BrokenBot") return { code: 1, stdout: "", stderr: "transient cli error" };
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            ok: true,
            result: {
              items: [
                { number: 77, title: "Run integration suite", description: "Running matrix checks" },
              ],
            },
          }),
        };
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    };

    const adapter = new OrcaAdapter(runner, () => null, { now: () => clock, activeWorkTtlMs: 12_000 });
    const first = await adapter.fetchActiveWork();
    expect(first).toEqual([
      { bot: "BuildBot", itemNumber: 77, title: "Run integration suite", status: "in_progress", detail: "Running matrix checks" },
    ]);
    const callsAfterFirst = calls;
    expect(callsAfterFirst).toBe(3); // bot list + BuildBot + BrokenBot (PausedBot skipped)

    // Within 12s TTL -> cached, zero additional CLI calls
    clock += 5_000;
    const cached = await adapter.fetchActiveWork();
    expect(cached).toEqual(first);
    expect(calls).toBe(callsAfterFirst);

    // Past 12s TTL -> refreshes
    clock += 8_000;
    await adapter.fetchActiveWork();
    expect(calls).toBe(callsAfterFirst + 3);

    // Total Orca CLI failure -> returns [] gracefully without throwing
    const failingAdapter = new OrcaAdapter(async () => ({ code: 1, stdout: "", stderr: "orca down" }), () => null);
    expect(await failingAdapter.fetchActiveWork()).toEqual([]);
  });

  test("normalizes Markdown-heavy item descriptions into clean single-paragraph activeWork[].detail", async () => {
    const mdRunner: Runner = async (args) => {
      if (args[0] === "bot" && args[1] === "list") {
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({ ok: true, result: { bots: [{ id: "b1", name: "ReviewBot", paused: false }] } }),
        };
      }
      if (args[0] === "bot" && args[1] === "item" && args[2] === "list" && args.includes("in-progress")) {
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            ok: true,
            result: {
              items: [
                {
                  number: 189,
                  title: "## **SWIPEDECK** `Queue Zero` 修正",
                  description: [
                    "### 背景",
                    "**Queue Zero** で `activeWork[].detail` が折り返される。",
                    "- `.queue-zero` のスクロール修正",
                    "* `08-overlays.css` 更新",
                    "+ __テスト__ 追加",
                  ].join("\n"),
                },
              ],
            },
          }),
        };
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    };

    const adapter = new OrcaAdapter(mdRunner, () => null);
    const items = await adapter.fetchActiveWork();
    expect(items).toHaveLength(1);
    expect(items[0]!.title).toBe("SWIPEDECK Queue Zero 修正");
    expect(items[0]!.detail).toBe("背景 Queue Zero で activeWork[].detail が折り返される。 .queue-zero のスクロール修正 08-overlays.css 更新 テスト 追加");
    expect(items[0]!.detail).not.toMatch(/#{2,}|[*_]{2}|`|\n/);
  });
});

describe("GET /api/summary route", () => {
  test("guardRequest enforces Host/Origin, sets Cache-Control: no-store, supports ?mode=demo and live", async () => {
    const runner: Runner = async (args) => {
      if (args[0] === "bot" && args[1] === "list") {
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({ ok: true, result: { bots: [{ id: "b1", name: "ReleaseBot", paused: false }] } }),
        };
      }
      if (args.includes("needs-you")) {
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({ ok: true, result: { items: [], counts: { needs_you: 0, in_progress: 1 } } }),
        };
      }
      if (args.includes("in-progress")) {
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            ok: true,
            result: { items: [{ number: 12, title: "Deploy staging", description: "Uploading artifacts" }] },
          }),
        };
      }
      return { code: 0, stderr: "", stdout: JSON.stringify({ ok: true, result: {} }) };
    };

    const app = createApp({ runner, inboxToken: INBOX_TOKEN, inboxStorePath: null, historyStorePath: null, notifySettingsPath: null });

    // Bad Host rejected
    const badHost = await app.fetch(new Request(`${HOST}/api/summary`, { headers: { host: "evil.example:4177" } }));
    expect(badHost.status).toBe(403);

    // Bad mode rejected
    const badMode = await app.fetch(new Request(`${HOST}/api/summary?mode=invalid`, { headers: { host: "127.0.0.1:4177" } }));
    expect(badMode.status).toBe(400);

    // Demo mode via ?mode=demo
    const demoRes = await app.fetch(new Request(`${HOST}/api/summary?mode=demo`, { headers: { host: "127.0.0.1:4177" } }));
    expect(demoRes.status).toBe(200);
    expect(demoRes.headers.get("cache-control")).toBe("no-store");
    const demoJson = (await demoRes.json()) as SummaryResponse;
    expect(demoJson.ok).toBe(true);
    expect(demoJson.activeWork).toHaveLength(2);
    expect(demoJson.activeWork.map((w) => w.bot)).toEqual(["BuildBot", "ReleaseBot"]);
    expect(demoJson.topCards.every((c) => c.source === "demo")).toBe(true);

    // Create an inbox ask and query live summary
    const created = await app.fetch(
      new Request(`${HOST}/api/inbox/asks`, {
        method: "POST",
        headers: { host: "127.0.0.1:4177", authorization: `Bearer ${INBOX_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          agent: "Claude Code",
          title: "Approve migration",
          decide: "Run DB migration now",
          timeoutSeconds: 30,
          options: [
            { label: "Run", reversible: false, why: "Schema drop cannot be undone" },
            { label: "Skip", reversible: true },
          ],
        }),
      }),
    );
    expect(created.status).toBe(201);

    // Default showPreview=false masks title & ask on /api/summary for lock-screen privacy (U3 Q6)
    const liveRes = await app.fetch(new Request(`${HOST}/api/summary?mode=live`, { headers: { host: "127.0.0.1:4177" } }));
    expect(liveRes.status).toBe(200);
    expect(liveRes.headers.get("cache-control")).toBe("no-store");
    const liveJson = (await liveRes.json()) as SummaryResponse;
    expect(liveJson.ok).toBe(true);
    expect(liveJson.pendingCount).toBe(1);
    expect(liveJson.urgentCount).toBe(1);
    expect(liveJson.topCards[0]).toMatchObject({
      source: "inbox",
      bot: "Claude Code",
      title: "",
      ask: "",
      irreversible: true,
    });
    expect(liveJson.activeWork).toEqual([
      { bot: "ReleaseBot", itemNumber: 12, title: "Deploy staging", status: "in_progress", detail: "Uploading artifacts" },
    ]);

    // When showPreview=true is enabled, /api/summary exposes the clipped title & ask
    app.notifySettings.update({ showPreview: true });
    const previewRes = await app.fetch(new Request(`${HOST}/api/summary?mode=live`, { headers: { host: "127.0.0.1:4177" } }));
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as SummaryResponse;
    expect(previewJson.topCards[0]).toMatchObject({
      source: "inbox",
      bot: "Claude Code",
      title: "Approve migration",
      irreversible: true,
    });
  });

  test("degrades gracefully (HTTP 200, never 500) when Orca CLI fails", async () => {
    const failingRunner: Runner = async () => ({ code: 1, stdout: "", stderr: "orca crashed" });
    const app = createApp({ runner: failingRunner, inboxToken: INBOX_TOKEN, inboxStorePath: null, historyStorePath: null });

    const res = await app.fetch(new Request(`${HOST}/api/summary`, { headers: { host: "127.0.0.1:4177" } }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SummaryResponse;
    expect(body.ok).toBe(true);
    expect(body.pendingCount).toBe(0);
    expect(body.urgentCount).toBe(0);
    expect(body.topCards).toEqual([]);
    expect(body.activeWork).toEqual([]);
  });

  test("demoMode server returns demo summary even without ?mode=demo", async () => {
    const app = createApp({ demoMode: true });
    const res = await app.fetch(new Request(`${HOST}/api/summary`, { headers: { host: "127.0.0.1:4177" } }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SummaryResponse;
    expect(body.ok).toBe(true);
    expect(body.activeWork.map((w) => w.bot)).toEqual(["BuildBot", "ReleaseBot"]);
    expect(body.topCards.every((c) => c.source === "demo")).toBe(true);
  });
});
