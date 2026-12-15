import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentUnreadCount,
  computeChatUnread,
  formatUnreadBadge,
  latestUnreadChannelForAgent,
  otherUnreadChannelsForAgent,
  shouldShowSessionUnreadDot,
  type ChatUnreadRow,
} from "../../src/shared/chat-unread";
import { createApp } from "../../src/server";
import type { RawAgentReadResult } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { ChatReadStore } from "../../src/server/chat-unread";
import type { RunResult } from "../../src/server/orca-adapter";
import type { AgentThread } from "../../src/shared/agent-chat";

const KEY_A = "a".repeat(32);
const KEY_B = "b".repeat(32);
const KEY_C = "c".repeat(32);

function makeHarness(opts: { dir?: string; cooldownMs?: number; inboxOnly?: boolean } = {}) {
  const secret = randomUUID() + randomUUID();
  const origin = "http://127.0.0.1";
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const item = {
    number: 71,
    status: "needs-you",
    title: "UI レビュー",
    owner: { name: "AtlasBot" },
    chat: { id: "chat-side", title: "デザイン確認", kind: "side" },
    question: { eventId: "ev-71", text: "この方針で進めますか？" },
  };
  const fixture = {
    chats: [
      { id: "chat-home", title: "Home", home: true },
      { id: "chat-side", title: "デザイン確認", home: false },
      { id: "chat-idle", title: "雑談ログ", home: false },
    ],
    reads: {
      "chat-home": {
        orcaSessionId: "chat-home",
        kind: "chat",
        state: "done",
        entries: [
          { kind: "message", role: "user", text: "PC側だけの自動タスク" },
          { kind: "message", role: "assistant", text: "PC側だけの応答" },
        ],
      },
      "chat-side": {
        orcaSessionId: "chat-side",
        kind: "chat",
        state: "done",
        entries: [],
      },
      "chat-idle": {
        orcaSessionId: "chat-idle",
        kind: "chat",
        state: "done",
        entries: [
          { kind: "message", role: "user", text: "無関係なPC会話" },
          { kind: "message", role: "assistant", text: "無関係な返事" },
        ],
      },
    } as Record<string, RawAgentReadResult>,
    calls: [] as string[][],
    readDelayMs: 0,
  };

  const historyPath = opts.dir ? join(opts.dir, "history.json") : null;
  const readStatePath = opts.dir ? join(opts.dir, "chat-read-state.json") : null;

  const app = createApp({
    demoMode: false,
    liveEnabled: true,
    demoShareEnabled: false,
    providers: opts.inboxOnly ? "inbox" : "all",
    publicUrl: null,
    allowedHosts: ["127.0.0.1"],
    lexiconPath: null,
    historyStorePath: historyPath,
    chatReadStatePath: readStatePath,
    chatUnreadSyncCooldownMs: opts.cooldownMs ?? 0,
    inboxStorePath: null,
    inboxToken: secret,
    botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
    mediaPolicy: { roots: [], denied: [] },
    runner: async (args) => {
      fixture.calls.push(args);
      switch (args.slice(0, 2).join(" ")) {
        case "bot list":
          return ok({ bots: [{ id: "atlas-1", name: "AtlasBot", paused: false }] });
        case "bot chats":
          return ok({ bot: "AtlasBot", chats: fixture.chats });
        case "bot item":
          return ok(args[2] === "list" ? { items: [item], counts: { needs_you: 1 } } : { item, events: [] });
        case "agent read": {
          if (fixture.readDelayMs > 0) await Bun.sleep(fixture.readDelayMs);
          const chatId = args[2]!;
          return ok(fixture.reads[chatId] ?? { orcaSessionId: chatId, kind: "chat", state: "done", entries: [] });
        }
        case "agent send":
          return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
        default:
          throw new Error("unexpected CLI: " + args.join(" "));
      }
    },
  });

  const call = async (
    path: string,
    optsReq: { method?: string; body?: unknown; auth?: "browser" | "agent" | "none"; host?: string; originHeader?: string } = {},
  ) => {
    const method = optsReq.method ?? (optsReq.body === undefined ? "GET" : "POST");
    const auth = optsReq.auth ?? "browser";
    const headers: Record<string, string> = {
      host: optsReq.host ?? "127.0.0.1",
      origin: optsReq.originHeader ?? origin,
    };
    if (optsReq.body !== undefined) headers["content-type"] = "application/json";
    if (auth === "browser") headers["x-swipedeck-token"] = app.token;
    if (auth === "agent") headers.authorization = "Bearer " + secret;
    const res = await app.fetch(
      new Request(origin + path, {
        method,
        headers,
        body: optsReq.body !== undefined ? JSON.stringify(optsReq.body) : undefined,
      }),
    );
    return { status: res.status, data: (await res.json()) as any };
  };

  return { app, fixture, call, secret, readStatePath };
}

describe("shared computeChatUnread & multi-session dot logic", () => {
  test("counts ONLY agent replies in channels where owner spoke from SwipeDeck", () => {
    const rows: ChatUnreadRow[] = [
      // Unrelated agent-only channel (no owner row) -> MUST NOT count
      { id: "r1", agent: "AtlasBot", channel: KEY_C, title: "PC Log", role: "agent", at: 5000, status: "received" },
      // SwipeDeck-initiated channel A: owner spoke, agent replied twice
      { id: "o1", agent: "AtlasBot", channel: KEY_A, title: "Home", role: "owner", at: 1000, status: "received" },
      { id: "a1", agent: "AtlasBot", channel: KEY_A, title: "Home", role: "agent", at: 1500, status: "received" },
      { id: "a2", agent: "AtlasBot", channel: KEY_A, title: "Home", role: "agent", at: 2000, status: "received" },
      // SwipeDeck-initiated channel B: owner spoke, agent replied later
      { id: "o2", agent: "AtlasBot", channel: KEY_B, title: "デザイン確認", role: "owner", at: 2100, status: "received" },
      { id: "b1", agent: "AtlasBot", channel: KEY_B, title: "デザイン確認", role: "agent", at: 3000, status: "received" },
    ];

    const summary = computeChatUnread(rows, {});
    expect(summary.totalUnread).toBe(3);
    expect(summary.byChannel[KEY_C]).toBeUndefined();
    expect(summary.byChannel[KEY_A]).toEqual({ unreadCount: 2, latestAt: 2000 });
    expect(summary.byChannel[KEY_B]).toEqual({ unreadCount: 1, latestAt: 3000 });
    expect(summary.byAgent.AtlasBot).toEqual({
      unreadCount: 3,
      unreadChannels: [KEY_B, KEY_A],
      latestChannelKey: KEY_B,
      latestAt: 3000,
    });
    expect(summary.latest).toEqual({
      agent: "AtlasBot",
      channelKey: KEY_B,
      channelLabel: "デザイン確認",
      at: 3000,
    });
    expect(latestUnreadChannelForAgent(summary, "AtlasBot")).toBe(KEY_B);

    // Opening latest unread channel (KEY_B) marks it read -> KEY_A still unread -> dot MUST show!
    const afterOpenB = computeChatUnread(rows, { [KEY_B]: 3000 });
    expect(afterOpenB.totalUnread).toBe(2);
    expect(otherUnreadChannelsForAgent(afterOpenB, "AtlasBot", KEY_B)).toEqual([KEY_A]);
    expect(shouldShowSessionUnreadDot(afterOpenB, "AtlasBot", KEY_B)).toBe(true);

    // Switching to KEY_A marks KEY_A read -> 0 unread left -> dot disappears!
    const afterOpenA = computeChatUnread(rows, { [KEY_B]: 3000, [KEY_A]: 2000 });
    expect(afterOpenA.totalUnread).toBe(0);
    expect(afterOpenA.latest).toBeNull();
    expect(shouldShowSessionUnreadDot(afterOpenA, "AtlasBot", KEY_A)).toBe(false);

    // Single unread session case: only KEY_B unread -> auto-opened & marked read -> NO dot!
    const singleUnread = computeChatUnread(rows.filter((r) => r.channel === KEY_B), { [KEY_B]: 3000 });
    expect(shouldShowSessionUnreadDot(singleUnread, "AtlasBot", KEY_B)).toBe(false);
  });

  test("Item #396: formatUnreadBadge formats 0 -> empty, 1..9 -> exact, 10+ -> 9+ and aggregates multi-bot counts cleanly", () => {
    expect(formatUnreadBadge(0)).toBe("");
    expect(formatUnreadBadge(-3)).toBe("");
    expect(formatUnreadBadge(Number.NaN)).toBe("");
    expect(formatUnreadBadge(Number.POSITIVE_INFINITY)).toBe("");
    for (let n = 1; n <= 9; n++) expect(formatUnreadBadge(n)).toBe(String(n));
    expect(formatUnreadBadge(10)).toBe("9+");
    expect(formatUnreadBadge(42)).toBe("9+");

    // Multi-bot aggregation: AtlasBot (2 unread) + RelayBot (10 unread) = 12 total -> dock "9+", AtlasBot "2", RelayBot "9+"
    const rows: ChatUnreadRow[] = [
      { id: "o-a", agent: "AtlasBot", channel: KEY_A, title: "Home", role: "owner", at: 1000, status: "received" },
      { id: "a-1", agent: "AtlasBot", channel: KEY_A, title: "Home", role: "agent", at: 1100, status: "received" },
      { id: "a-2", agent: "AtlasBot", channel: KEY_A, title: "Home", role: "agent", at: 1200, status: "received" },
      { id: "o-b", agent: "RelayBot", channel: KEY_B, title: "Ops", role: "owner", at: 2000, status: "received" },
      ...Array.from({ length: 10 }, (_, idx) => ({
        id: `b-${idx}`,
        agent: "RelayBot",
        channel: KEY_B,
        title: "Ops",
        role: "agent" as const,
        at: 2100 + idx * 10,
        status: "received" as const,
      })),
    ];
    const summary = computeChatUnread(rows, {});
    expect(summary.totalUnread).toBe(12);
    expect(agentUnreadCount(summary, "AtlasBot")).toBe(2);
    expect(agentUnreadCount(summary, "RelayBot")).toBe(10);
    expect(formatUnreadBadge(summary.totalUnread)).toBe("9+");
    expect(formatUnreadBadge(agentUnreadCount(summary, "AtlasBot"))).toBe("2");
    expect(formatUnreadBadge(agentUnreadCount(summary, "RelayBot"))).toBe("9+");

    // Reading RelayBot leaves only AtlasBot (2)
    const afterRelayRead = computeChatUnread(rows, { [KEY_B]: 3000 });
    expect(afterRelayRead.totalUnread).toBe(2);
    expect(formatUnreadBadge(afterRelayRead.totalUnread)).toBe("2");
    expect(formatUnreadBadge(agentUnreadCount(afterRelayRead, "RelayBot"))).toBe("");

    // Reading AtlasBot clears everything to 0
    const afterAllRead = computeChatUnread(rows, { [KEY_B]: 3000, [KEY_A]: 2000 });
    expect(afterAllRead.totalUnread).toBe(0);
    expect(formatUnreadBadge(afterAllRead.totalUnread)).toBe("");
  });

  test("Item #396: 63-unread-chat-blink.css isolates blink/badge styling, retro steps(2, end), reduced-motion stop, and zero Signal Red", () => {
    const blinkCss = readFileSync("src/client/styles/63-unread-chat-blink.css", "utf8");
    expect(blinkCss).toContain("prefers-reduced-motion: reduce");
    expect(blinkCss).toContain('body[data-user-motion="off"]');
    expect(blinkCss).toContain("steps(2, end)");
    expect(blinkCss).toContain("tabular-nums");
    expect(blinkCss).not.toMatch(/signal-red|#ee4b3c|#ff7169|#d93626/i);
  });
});

describe("ChatReadStore persistence, 0o600 permissions, corrupt fallback, symlink refusal", () => {
  test("atomically persists 0o600 JSON, reloads cleanly, and recovers from corrupt JSON", () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-unread-store-"));
    try {
      const file = join(dir, "chat-read-state.json");
      const store1 = new ChatReadStore(file);
      expect(store1.markRead(KEY_A, 12345)).toEqual({ changed: true, readAt: 12345 });
      // Monotonic: older timestamp never regresses watermark
      expect(store1.markRead(KEY_A, 10000)).toEqual({ changed: false, readAt: 12345 });
      expect(statSync(file).mode & 0o777).toBe(0o600);

      const store2 = new ChatReadStore(file);
      expect(store2.get(KEY_A)).toBe(12345);

      // Corrupt JSON falls back cleanly to empty state and heals on next valid write
      writeFileSync(file, "{not-valid-json", { mode: 0o600 });
      const logs: string[] = [];
      const store3 = new ChatReadStore(file, (m) => logs.push(m));
      expect(store3.get(KEY_A)).toBe(0);
      expect(logs.some((l) => l.includes("corrupt"))).toBe(true);
      store3.markRead(KEY_B, 55555);
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ v: 1, readAt: { [KEY_B]: 55555 } });
      expect(statSync(file).mode & 0o777).toBe(0o600);

      // Symlink path is refused for both read and write
      const target = join(dir, "real.json");
      writeFileSync(target, JSON.stringify({ v: 1, readAt: { [KEY_A]: 99999 } }), { mode: 0o600 });
      const link = join(dir, "link-read-state.json");
      symlinkSync(target, link);
      const symStore = new ChatReadStore(link);
      expect(symStore.get(KEY_A)).toBe(0);
      symStore.markRead(KEY_B, 77777);
      // Original symlink target must remain untouched
      expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ v: 1, readAt: { [KEY_A]: 99999 } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("API security, lightweight Orca sync, and Inbox/Orca unread flow", () => {
  test("guardRequest rejects missing CSRF / bad host / bad origin (403) and bad input (400)", async () => {
    const { app, call } = makeHarness();
    try {
      expect((await call("/api/agent/read", { body: { channelKey: KEY_A }, auth: "none" })).status).toBe(403);
      expect((await call("/api/agent/read", { body: { channelKey: KEY_A }, host: "evil.example" })).status).toBe(403);
      expect((await call("/api/agent/read", { body: { channelKey: KEY_A }, originHeader: "https://evil.example" })).status).toBe(403);
      expect((await call("/api/agent/unread", { host: "evil.example" })).status).toBe(403);

      expect((await call("/api/agent/read", { body: { channelKey: "not-hex-32" } })).status).toBe(400);
      expect((await call("/api/agent/read", { body: { channelKey: "A".repeat(32) } })).status).toBe(400);
      expect((await call("/api/agent/read", { body: { channelKey: KEY_A, readAt: -5 } })).status).toBe(400);
      expect((await call("/api/agent/read", { body: { channelKey: KEY_A, readAt: "123" } })).status).toBe(400);
      expect((await call("/api/agent/read", { body: { channelKey: KEY_A, readAt: Date.now() + 999_999_999 } })).status).toBe(400);

      expect((await call("/api/agent/unread", { method: "POST", body: {} })).status).toBe(405);
      expect((await call("/api/agent/read", { method: "GET" })).status).toBe(405);
    } finally {
      app.inbox?.dispose();
    }
  });

  test("zero wasted Orca CLI calls when no status=accepted rows exist; syncs ONLY accepted channel + dedupes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-unread-orca-"));
    try {
      const { app, fixture, call, readStatePath } = makeHarness({ dir, cooldownMs: 500 });
      try {
        // Initial unread check with no sent messages -> ZERO Orca CLI calls!
        const initial = await call("/api/agent/unread");
        expect(initial.status).toBe(200);
        expect(initial.data.totalUnread).toBe(0);
        expect(fixture.calls).toEqual([]);

        // Open thread to discover channel keys, then send 1 message ONLY in chat-side
        const thread = (await call("/api/agent/thread", { body: { agent: "AtlasBot" } })).data as AgentThread;
        const sideChannel = thread.channels.find((c) => c.title === "デザイン確認")!;
        const homeChannel = thread.channels.find((c) => c.home)!;
        expect(sideChannel).toBeTruthy();
        expect(homeChannel).toBeTruthy();

        const sendRes = await call("/api/agent/message", {
          body: { agent: "AtlasBot", channel: sideChannel.key, text: "進捗を教えて", requestId: "req-unread-01", confirmSend: true },
        });
        expect(sendRes.status).toBe(200);
        expect(sendRes.data.message.status).toBe("accepted");

        // Bot replies in chat-side (and unrelated PC turns exist in chat-home / chat-idle)
        fixture.reads["chat-side"] = {
          orcaSessionId: "chat-side",
          kind: "chat",
          state: "done",
          entries: [
            { kind: "message", role: "user", text: "進捗を教えて" },
            { kind: "message", role: "assistant", text: "デザイン確認の修正を完了しました。" },
          ],
        };
        fixture.calls.length = 0;
        fixture.readDelayMs = 25;

        // Concurrent GET /api/agent/unread -> deduped to ONE sync, ONLY reading chat-side!
        const [u1, u2] = await Promise.all([call("/api/agent/unread"), call("/api/agent/unread")]);
        expect(u1.status).toBe(200);
        expect(u2.status).toBe(200);
        expect(u1.data.totalUnread).toBe(1);
        expect(u1.data.latest).toMatchObject({ agent: "AtlasBot", channelKey: sideChannel.key, channelLabel: "デザイン確認" });

        const agentReadCalls = fixture.calls.filter((c) => c[0] === "agent" && c[1] === "read");
        expect(agentReadCalls).toHaveLength(1);
        expect(agentReadCalls[0]![2]).toBe("chat-side");

        // Now status became "received" -> subsequent GET /api/agent/unread makes ZERO Orca CLI calls!
        fixture.calls.length = 0;
        const u3 = await call("/api/agent/unread");
        expect(u3.data.totalUnread).toBe(1);
        expect(fixture.calls).toEqual([]);

        // Marking read via POST /api/agent/read clears immediately and writes 0o600 chat-read-state.json
        const markRes = await call("/api/agent/read", { body: { channelKey: sideChannel.key } });
        expect(markRes.status).toBe(200);
        expect(markRes.data.unread.totalUnread).toBe(0);
        expect(statSync(readStatePath!).mode & 0o777).toBe(0o600);

        // Reloading a brand new app against the same directory preserves read state!
        const app2 = makeHarness({ dir }).app;
        try {
          expect(app2.chatUnread.summary().totalUnread).toBe(0);
        } finally {
          app2.inbox?.dispose();
        }
      } finally {
        app.inbox?.dispose();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("POST /api/agent/thread auto-marks viewed channel read; Inbox reply increments unread immediately", async () => {
    const { app, call } = makeHarness({ inboxOnly: true });
    try {
      const chId = "inbox-ch-01";
      await call("/api/inbox/chat", {
        auth: "agent",
        body: { agent: "RelayBot", session: "相談A", action: "poll", channelId: chId },
      });
      const thread = (await call("/api/agent/thread", { body: { agent: "RelayBot" } })).data as AgentThread;
      const channelKey = thread.selected!;
      const sent = await call("/api/agent/message", {
        body: { agent: "RelayBot", channel: channelKey, text: "確認よろしく", requestId: "req-inbox-01", confirmSend: true },
      });
      expect(sent.status).toBe(200);

      await call("/api/inbox/chat", {
        auth: "agent",
        body: { agent: "RelayBot", session: "相談A", action: "reply", channelId: chId, replyTo: "req-inbox-01", text: "了解しました！", requestId: "rep-inbox-01" },
      });

      const unread = await call("/api/agent/unread");
      expect(unread.data.totalUnread).toBe(1);
      expect(unread.data.latest.agent).toBe("RelayBot");
      expect(unread.data.latest.channelKey).toBe(channelKey);

      // Opening thread marks read automatically
      const opened = await call("/api/agent/thread", { body: { agent: "RelayBot", channel: channelKey } });
      expect(opened.status).toBe(200);
      expect((await call("/api/agent/unread")).data.totalUnread).toBe(0);
    } finally {
      app.inbox?.dispose();
    }
  });

  test("POST /api/agent/thread with markRead=false (History tab) preserves unread until explicit read", async () => {
    const { app, fixture, call } = makeHarness();
    try {
      const thread = (await call("/api/agent/thread", { body: { agent: "AtlasBot" } })).data as AgentThread;
      const sideChannel = thread.channels.find((c) => c.title === "デザイン確認")!;
      await call("/api/agent/message", {
        body: { agent: "AtlasBot", channel: sideChannel.key, text: "履歴閲覧中のテスト", requestId: "req-hist-001", confirmSend: true },
      });

      fixture.reads["chat-side"] = {
        orcaSessionId: "chat-side",
        kind: "chat",
        state: "done",
        entries: [
          { kind: "message", role: "user", text: "履歴閲覧中のテスト" },
          { kind: "message", role: "assistant", text: "履歴タブ閲覧中に届いた返信です。" },
        ],
      };

      // Reading thread with markRead: false syncs the reply but MUST NOT clear unread
      const whileOnHistory = await call("/api/agent/thread", {
        body: { agent: "AtlasBot", channel: sideChannel.key, markRead: false },
      });
      expect(whileOnHistory.status).toBe(200);
      expect(whileOnHistory.data.messages.some((m: { role: string }) => m.role === "agent")).toBe(true);

      const unreadDuringHistory = await call("/api/agent/unread?sync=0");
      expect(unreadDuringHistory.data.totalUnread).toBe(1);
      expect(unreadDuringHistory.data.byChannel[sideChannel.key]?.unreadCount).toBe(1);

      // Switching back to Messages tab triggers POST /api/agent/read -> clears immediately
      const cleared = await call("/api/agent/read", { body: { channelKey: sideChannel.key } });
      expect(cleared.status).toBe(200);
      expect(cleared.data.unread.totalUnread).toBe(0);
    } finally {
      app.inbox?.dispose();
    }
  });

  test("zero innerHTML, Option B outline-only two-dot SVG, and no removed unread pill markup", () => {
    const files = ["src/client/chat-unread.ts", "src/client/rail.ts", "src/client/agent-dialog.ts"];
    for (const rel of files) {
      const src = readFileSync(rel, "utf8");
      expect(src).not.toMatch(/\.innerHTML\s*=/);
      expect(src).not.toMatch(/insertAdjacentHTML/);
    }
    const clientUnread = readFileSync("src/client/chat-unread.ts", "utf8");
    const html = readFileSync("src/client/index.template.html", "utf8");
    const css = readFileSync("src/client/styles/56-chat-unread.css", "utf8");
    expect(clientUnread).toContain("bb-halo");
    expect(clientUnread).toContain("bb-stroke");
    expect(clientUnread).toContain("bb-dot");
    expect(clientUnread).toContain("bubble-round");
    expect(clientUnread).toContain("bubble-sharp");
    expect(css).toContain(".bb-stroke");
    expect(css).toContain(".bb-dot");
    expect(html).not.toContain("chatUnreadBar");
    expect(html).not.toContain("chatUnreadChip");
    expect(css).not.toContain(".chat-unread-bar");
    expect(css).not.toContain(".chat-unread-chip");
  });
});
