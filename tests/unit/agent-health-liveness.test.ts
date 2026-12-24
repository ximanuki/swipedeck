// Unit tests for #421 U5: GET /api/inbox/health + AgentActivityTracker + liveness classification.
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentThread } from "../../src/shared/agent-chat";
import { formatAgentLiveness, formatThreadLiveness, livenessReferenceNow } from "../../src/client/liveness";
import { setLocale } from "../../src/client/i18n";
import { DeckState } from "../../src/client/state";
import {
  AGENT_ACTIVE_WINDOW_MS,
  classifyAgentLiveness,
  describeRelativeActivity,
  isAgentRecentlyActive,
  type InboxHealthResponse,
} from "../../src/shared/agent-liveness";
import {
  AGENT_ACTIVITY_FLUSH_INTERVAL_MS,
  AGENT_ACTIVITY_MAX_BYTES,
  AgentActivityTracker,
} from "../../src/server/agent-activity";
import { BotAvatars } from "../../src/server/bot-avatars";
import { createApp, VERSION } from "../../src/server/index";
import { mergeBots } from "../../src/server/inbox";
import { buildAllowedHosts } from "../../src/server/security";
import type { BotStatus } from "../../src/shared/types";
import { EXIT_WITH_PARENT, track } from "../fixtures/children";

const temps: string[] = [];
function makeTmp(prefix = "sd-u5-"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

const ORIGIN = "http://127.0.0.1:4177";
const HOST = "127.0.0.1:4177";

describe("shared/agent-liveness classification & relative formatting", () => {
  test("classifies active vs idle strictly at the 15-minute (900,000 ms) boundary", () => {
    expect(AGENT_ACTIVE_WINDOW_MS).toBe(15 * 60 * 1000);
    const now = 1_766_000_000_000;
    expect(classifyAgentLiveness(now, now)).toBe("active");
    expect(classifyAgentLiveness(now + 5_000, now)).toBe("active"); // slight forward skew
    expect(classifyAgentLiveness(now - AGENT_ACTIVE_WINDOW_MS, now)).toBe("active"); // exact 15m boundary
    expect(classifyAgentLiveness(now - AGENT_ACTIVE_WINDOW_MS - 1, now)).toBe("idle"); // 15m + 1ms
    expect(classifyAgentLiveness(now - 60 * 60_000, now)).toBe("idle");
    expect(isAgentRecentlyActive(now - AGENT_ACTIVE_WINDOW_MS, now)).toBe(true);
    expect(isAgentRecentlyActive(now - AGENT_ACTIVE_WINDOW_MS - 1, now)).toBe(false);
  });

  test("returns undefined for missing or invalid timestamps", () => {
    const now = 1_766_000_000_000;
    expect(classifyAgentLiveness(undefined, now)).toBeUndefined();
    expect(classifyAgentLiveness(null, now)).toBeUndefined();
    expect(classifyAgentLiveness(0, now)).toBeUndefined();
    expect(classifyAgentLiveness(-100, now)).toBeUndefined();
    expect(classifyAgentLiveness(Number.NaN, now)).toBeUndefined();
    expect(classifyAgentLiveness(Number.POSITIVE_INFINITY, now)).toBeUndefined();
    expect(isAgentRecentlyActive(undefined, now)).toBe(false);
  });

  test("formats relative elapsed time units cleanly", () => {
    const now = 1_766_000_000_000;
    expect(describeRelativeActivity(now - 10_000, now)).toEqual({ unit: "just_now", count: 0 });
    expect(describeRelativeActivity(now - 59_999, now)).toEqual({ unit: "just_now", count: 0 });
    expect(describeRelativeActivity(now - 60_000, now)).toEqual({ unit: "minutes", count: 1 });
    expect(describeRelativeActivity(now - 25 * 60_000, now)).toEqual({ unit: "minutes", count: 25 });
    expect(describeRelativeActivity(now - 3_600_000, now)).toEqual({ unit: "hours", count: 1 });
    expect(describeRelativeActivity(now - 2 * 86_400_000, now)).toEqual({ unit: "days", count: 2 });
    // Non-finite or non-positive inputs safely fall back to just_now (P2-2).
    expect(describeRelativeActivity(Number.NaN, now)).toEqual({ unit: "just_now", count: 0 });
    expect(describeRelativeActivity(Number.POSITIVE_INFINITY, now)).toEqual({ unit: "just_now", count: 0 });
    expect(describeRelativeActivity(0, now)).toEqual({ unit: "just_now", count: 0 });
    expect(describeRelativeActivity(-1000, now)).toEqual({ unit: "just_now", count: 0 });
  });
});

describe("client liveness clockOffsetMs and 15-minute transition boundaries (P1-2)", () => {
  test("never rewinds/freezes at 61s or 3h and transitions active -> idle past 15m", () => {
    setLocale("ja");
    const t0 = 1_766_000_000_000;
    const state = new DeckState();
    const bot: BotStatus = {
      id: "inbox:Muse",
      name: "Muse",
      paused: false,
      chats: 1,
      needsYou: 0,
      inProgress: 0,
      led: "idle",
      origin: "external",
      lastActiveAt: t0,
      liveness: "active", // Stale snapshot from /api/queue at t0
    };
    // Synchronized clock (skew = 0): clockOffsetMs must be 0.
    state.load([], [bot], "live", [], t0, t0);
    expect(state.clockOffsetMs).toBe(0);

    expect(formatAgentLiveness(bot, state.clockOffsetMs, t0 + 55_000)).toEqual({
      liveness: "active",
      text: "最終活動: たった今",
    });
    // 61s after fetch: must advance to 1分前 (not rewind to たった今).
    expect(formatAgentLiveness(bot, state.clockOffsetMs, t0 + 61_000)).toEqual({
      liveness: "active",
      text: "最終活動: 1分前",
    });
    // 15m20s after lastActiveAt: must re-classify as idle even though bot.liveness was "active".
    expect(formatAgentLiveness(bot, state.clockOffsetMs, t0 + 15 * 60_000 + 20_000)).toEqual({
      liveness: "idle",
      text: "しばらく動きなし・15分前",
    });
    // 3h after lastActiveAt: monotonically advances to 3時間前.
    expect(formatAgentLiveness(bot, state.clockOffsetMs, t0 + 3 * 3_600_000)).toEqual({
      liveness: "idle",
      text: "しばらく動きなし・3時間前",
    });

    // Shifted server clock (+25m ahead of local): offset preserves server timeline monotonically.
    const serverT0 = t0 + 25 * 60_000;
    state.sync([], [bot], "live", [], undefined, serverT0, t0);
    expect(state.clockOffsetMs).toBe(25 * 60_000);
    expect(livenessReferenceNow(state.clockOffsetMs, t0 + 2 * 60_000)).toBe(serverT0 + 2 * 60_000);
    expect(formatAgentLiveness(bot, state.clockOffsetMs, t0 + 2 * 60_000)).toEqual({
      liveness: "idle",
      text: "しばらく動きなし・27分前",
    });
  });
});

describe("AgentActivityTracker persistence, throttling, security & resilience", () => {
  test("throttles disk writes to once per 60s and flushes atomically with 0600 permissions on dispose()", () => {
    const dir = makeTmp();
    const storePath = join(dir, "agent-activity.json");
    let fakeNow = 1_766_000_000_000;

    const tracker = new AgentActivityTracker({
      path: storePath,
      now: () => fakeNow,
      flushIntervalMs: AGENT_ACTIVITY_FLUSH_INTERVAL_MS,
    });

    // Touch within the first 60s: stays in memory only (0 disk writes).
    expect(tracker.touch("Muse")).toBe(true);
    expect(existsSync(storePath)).toBe(false);
    expect(tracker.hasPendingFlush).toBe(true);

    fakeNow += 30_000;
    expect(tracker.touch("Grok Bot")).toBe(true);
    expect(existsSync(storePath)).toBe(false);

    // Reaching 60s since dirtySince triggers one atomic flush.
    fakeNow += 30_000;
    expect(tracker.touch("Muse")).toBe(true);
    expect(existsSync(storePath)).toBe(true);
    expect(tracker.hasPendingFlush).toBe(false);
    expect(statSync(storePath).mode & 0o777).toBe(0o600);

    const written1 = JSON.parse(readFileSync(storePath, "utf8")) as {
      v: number;
      agents: Record<string, { name: string; lastActiveAt: number }>;
    };
    expect(written1.v).toBe(1);
    expect(written1.agents["muse"]?.lastActiveAt).toBe(fakeNow);
    expect(written1.agents["grok bot"]?.lastActiveAt).toBe(fakeNow - 30_000);

    // Another touch 10s later is NOT written yet (throttled), then flushed by dispose().
    fakeNow += 10_000;
    expect(tracker.touch("TenTen")).toBe(true);
    expect(tracker.hasPendingFlush).toBe(true);
    const beforeDispose = JSON.parse(readFileSync(storePath, "utf8")) as { agents: Record<string, unknown> };
    expect(beforeDispose.agents["tenten"]).toBeUndefined();

    tracker.dispose();
    expect(tracker.hasPendingFlush).toBe(false);
    expect(statSync(storePath).mode & 0o777).toBe(0o600);

    // Restart recovery: a fresh tracker loads all persisted timestamps.
    const reloaded = new AgentActivityTracker({ path: storePath, now: () => fakeNow });
    expect(reloaded.lastActiveAt("Muse")).toBe(fakeNow - 10_000);
    expect(reloaded.lastActiveAt("Grok Bot")).toBe(fakeNow - 40_000);
    expect(reloaded.lastActiveAt("TenTen")).toBe(fakeNow);
    expect(reloaded.liveness("TenTen")).toBe("active");
    reloaded.dispose();
  });

  test("scheduled timer flushes automatically after flushIntervalMs", async () => {
    const dir = makeTmp();
    const storePath = join(dir, "agent-activity.json");
    const tracker = new AgentActivityTracker({
      path: storePath,
      flushIntervalMs: 35,
    });
    tracker.touch("TimerBot");
    expect(existsSync(storePath)).toBe(false);
    await new Promise((r) => setTimeout(r, 90));
    expect(existsSync(storePath)).toBe(true);
    expect(statSync(storePath).mode & 0o777).toBe(0o600);
    tracker.dispose();
  });

  test("refuses symlink at storePath on load and on flush without modifying target", () => {
    const dir = makeTmp();
    const victim = join(dir, "victim.txt");
    const linkPath = join(dir, "agent-activity.json");
    writeFileSync(victim, "DO_NOT_OVERWRITE", { mode: 0o600 });
    symlinkSync(victim, linkPath);

    const logs: string[] = [];
    const tracker = new AgentActivityTracker({
      path: linkPath,
      log: (m) => logs.push(m),
    });
    expect(tracker.readOnly).toBe(true);
    expect(tracker.touch("Muse")).toBe(true);
    expect(tracker.flush()).toBe(false);
    tracker.dispose();
    expect(readFileSync(victim, "utf8")).toBe("DO_NOT_OVERWRITE");
    expect(logs.some((m) => m.includes("not a regular file"))).toBe(true);

    // Also test symlink introduced after load before flush:
    const dir2 = makeTmp();
    const victim2 = join(dir2, "victim2.txt");
    const link2 = join(dir2, "agent-activity.json");
    writeFileSync(victim2, "STILL_SAFE", { mode: 0o600 });
    const t2 = new AgentActivityTracker({ path: link2, flushIntervalMs: 60_000 });
    t2.touch("Muse");
    symlinkSync(victim2, link2);
    expect(t2.flush()).toBe(false);
    expect(t2.readOnly).toBe(true);
    t2.dispose();
    expect(readFileSync(victim2, "utf8")).toBe("STILL_SAFE");
  });

  test("falls back safely on corrupt JSON or oversized file without crashing startup", () => {
    const dir = makeTmp();
    const storePath = join(dir, "agent-activity.json");
    writeFileSync(storePath, "{broken json", { mode: 0o600 });

    const logs: string[] = [];
    const t1 = new AgentActivityTracker({ path: storePath, log: (m) => logs.push(m) });
    expect(t1.snapshot()).toEqual([]);
    expect(readdirSync(dir).some((f) => f.startsWith("agent-activity.json.unreadable-"))).toBe(true);
    expect(logs.some((m) => m.includes("moved aside"))).toBe(true);
    // Subsequent touches + dispose persist cleanly to a fresh file.
    t1.touch("RecoveredBot");
    t1.dispose();
    expect(existsSync(storePath)).toBe(true);
    const t2 = new AgentActivityTracker({ path: storePath });
    expect(t2.lastActiveAt("RecoveredBot")).toBeGreaterThan(0);
    t2.dispose();

    // Oversized file also falls back safely without throwing.
    const dir2 = makeTmp();
    const bigPath = join(dir2, "agent-activity.json");
    writeFileSync(bigPath, " ".repeat(AGENT_ACTIVITY_MAX_BYTES + 100), { mode: 0o600 });
    const t3 = new AgentActivityTracker({ path: bigPath });
    expect(t3.snapshot()).toEqual([]);
    t3.dispose();
  });

  test("mergeBots preserves and merges lastActiveAt and liveness", () => {
    const base: BotStatus = {
      id: "orca:Muse",
      name: "Muse",
      paused: false,
      chats: 1,
      needsYou: 0,
      inProgress: 0,
      led: "idle",
      lastActiveAt: 1000,
      liveness: "idle",
    };
    const incoming: BotStatus = {
      id: "inbox:Muse",
      name: "Muse",
      paused: false,
      chats: 0,
      needsYou: 1,
      inProgress: 0,
      led: "needs-you",
      lastActiveAt: 5000,
      liveness: "active",
    };
    const merged = mergeBots([base], [incoming]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.lastActiveAt).toBe(5000);
    expect(merged[0]?.liveness).toBe("active");
  });

  test("handles 161-256 max-length 64-char Japanese agent names without exceeding cap or breaking 60s throttle (P1-3)", () => {
    const dir = makeTmp();
    const storePath = join(dir, "agent-activity.json");
    let fakeNow = 1_766_000_000_000;
    const logs: string[] = [];
    const tracker = new AgentActivityTracker({
      path: storePath,
      now: () => fakeNow,
      flushIntervalMs: AGENT_ACTIVITY_FLUSH_INTERVAL_MS,
      log: (m) => logs.push(m),
    });

    // 256 valid 64-char Japanese names (UTF-8 ~192 bytes each -> ~110 KiB JSON, well within 256 KiB cap)
    const prefix = "あ".repeat(60);
    for (let i = 0; i < 256; i++) {
      const name = `${prefix}${String(i).padStart(4, "0")}`;
      expect(tracker.touch(name)).toBe(true);
    }
    expect(existsSync(storePath)).toBe(false);

    // Advance 60s -> flushes atomically with 0600 permissions, zero cap errors.
    fakeNow += 60_000;
    expect(tracker.touch("Muse")).toBe(true);
    expect(existsSync(storePath)).toBe(true);
    expect(statSync(storePath).mode & 0o777).toBe(0o600);
    expect(tracker.hasPendingFlush).toBe(false);
    expect(logs).toEqual([]);

    // 5 touches at 1s intervals stay throttled (zero extra writes/logs).
    for (let i = 0; i < 5; i++) {
      fakeNow += 1_000;
      expect(tracker.touch("Muse")).toBe(true);
    }
    expect(tracker.hasPendingFlush).toBe(true);
    expect(logs).toEqual([]);
    tracker.dispose();
    expect(tracker.hasPendingFlush).toBe(false);

    // Reload recovers all entries cleanly.
    const reloaded = new AgentActivityTracker({ path: storePath, now: () => fakeNow });
    expect(reloaded.snapshot().length).toBe(256);
    expect(reloaded.lastActiveAt("Muse")).toBe(fakeNow);
    reloaded.dispose();
  });

  test("preserves 60s throttle on disk write errors and ignores touch() after dispose()", () => {
    const dir = makeTmp();
    // Point storePath inside a file (non-directory) so writeFileAtomic throws reliably.
    const blocker = join(dir, "not-a-dir");
    writeFileSync(blocker, "x", { mode: 0o600 });
    const badPath = join(blocker, "agent-activity.json");
    let fakeNow = 1_766_000_000_000;
    const logs: string[] = [];
    const tracker = new AgentActivityTracker({
      path: badPath,
      now: () => fakeNow,
      flushIntervalMs: 60_000,
      log: (m) => logs.push(m),
    });

    tracker.touch("Muse");
    fakeNow += 60_000;
    tracker.touch("Muse"); // Triggers 1 failed flush attempt
    expect(logs.length).toBe(1);
    for (let i = 0; i < 5; i++) {
      fakeNow += 1_000;
      tracker.touch("Muse"); // Must stay throttled (no log storm)
    }
    expect(logs.length).toBe(1);

    tracker.dispose();
    expect(tracker.touch("AfterDispose")).toBe(false);
  });

  test("clamps future timestamps (> now + 60s) on both load() and touch() (P2-2)", () => {
    const dir = makeTmp();
    const storePath = join(dir, "agent-activity.json");
    const now = 1_766_000_000_000;
    const farFuture = now + 60 * 60_000; // +1 hour in the future
    writeFileSync(
      storePath,
      JSON.stringify({ v: 1, agents: { clockbot: { name: "ClockBot", lastActiveAt: farFuture } } }),
      { mode: 0o600 },
    );

    const tracker = new AgentActivityTracker({ path: storePath, now: () => now });
    expect(tracker.lastActiveAt("ClockBot")).toBe(now);
    // Touching with a far-future explicit timestamp also clamps back to now.
    tracker.touch("SkewBot", farFuture);
    expect(tracker.lastActiveAt("SkewBot")).toBe(now);
    tracker.dispose();
  });
});

describe("Orca activity in Agent Chat (#519)", () => {
  const now = Date.parse("2026-12-19T15:23:00+09:00");
  const stale = now - 6 * 86_400_000;
  const recent = Date.parse("2026-12-19T15:18:00+09:00");
  const bot = { lastActiveAt: stale, liveness: "idle" as const };
  const thread: AgentThread = {
    ok: true, agent: "Studio", messages: [], history: [], selected: "home",
    channels: [{ key: "home", title: "Home", source: "orca", state: "open" }],
    recent: { at: recent, asked: "Check the draft" },
  };

  test("work without a pending send wins over a six-day-old Inbox timestamp", () => {
    setLocale("ja");
    for (const motion of [{ selfWorking: true, workerCount: 1 }, { selfWorking: true }, { workerCount: 1 },
      { inProgress: 1 }, { led: "in-progress" as const }]) {
      expect(formatThreadLiveness({ ...bot, ...motion }, thread, 0, now)).toEqual({ liveness: "active", text: "作業中" });
    }
    const nextDay = Date.parse("2026-12-20T19:48:00+09:00");
    const nextBot = { ...bot, lastActiveAt: nextDay - 6 * 86_400_000 };
    expect(formatThreadLiveness({ ...nextBot, selfWorking: true, workerCount: 1 }, thread, 0, nextDay)?.text).toBe("作業中");
    expect(formatThreadLiveness(nextBot, thread, 0, nextDay)?.text).toBe("しばらく動きなし・1日前");
    expect(formatThreadLiveness(undefined, { ...thread, working: true }, 0, now)?.text).toBe("作業中");
    expect(formatThreadLiveness(bot, { ...thread, channels: [{ ...thread.channels[0]!, working: true }] }, 0, now)?.text).toBe("作業中");
    expect(formatThreadLiveness(bot, thread, 0, now)?.text).toBe("最終活動: 5分前");
    const messages: AgentThread["messages"] = [
      { id: "new", role: "agent", at: now - 120_000, status: "received", text: "Ready" },
      { id: "old", role: "owner", at: stale, status: "received", text: "Earlier" },
    ];
    expect(formatThreadLiveness(bot, { ...thread, messages }, 0, now)?.text).toBe("最終活動: 2分前");
    expect(formatThreadLiveness({ lastActiveAt: now }, thread, 0, now)?.text).toBe("最終活動: たった今");
    expect(formatThreadLiveness(bot, { ...thread, recent: undefined, messages }, 0, now)?.text).toBe("最終活動: 2分前");
    expect(formatThreadLiveness(bot, thread, 0, now + 20 * 60_000)?.text).toBe("しばらく動きなし・25分前");
  });

  test("a queued owner message does not wake a disconnected Inbox-only agent", () => {
    setLocale("ja");
    const inbox: AgentThread = {
      ...thread, recent: undefined, channels: [{ ...thread.channels[0]!, source: "inbox", connected: false, lastActivityAt: now }],
      messages: [{ id: "pending", role: "owner", at: now, status: "queued", text: "Anyone there?" }],
    };
    expect(formatThreadLiveness(bot, inbox, 0, now)).toEqual({ liveness: "idle", text: "しばらく動きなし・6日前" });
  });

  test("a pure Inbox reply or poll refreshes an open thread while the queue is stale", () => {
    setLocale("ja");
    const inbox: AgentThread = {
      ...thread, recent: undefined, channels: [{ ...thread.channels[0]!, source: "inbox", lastPollAt: stale }],
      messages: [{ id: "reply", role: "agent", at: now, status: "received", text: "Ready" }],
    };
    const active = { liveness: "active", text: "最終活動: たった今" } as const;
    expect(formatThreadLiveness(bot, inbox, 0, now)).toEqual(active);
    inbox.messages = [];
    inbox.channels[0]!.lastPollAt = now;
    expect(formatThreadLiveness(bot, inbox, 0, now)).toEqual(active);
    inbox.channels[0]!.lastPollAt = stale;
    expect(formatThreadLiveness(bot, { ...inbox, lastActiveAt: now }, 0, now)).toEqual(active);
  });

  test("a mixed agent stays idle for queued Inbox and uncertain Orca sends", () => {
    setLocale("ja");
    const channels: AgentThread["channels"] = [
      { ...thread.channels[0]!, lastActivityAt: now },
      { key: "box", title: "Inbox", source: "inbox", state: "open", connected: false, lastPollAt: stale, lastActivityAt: now },
    ];
    for (const [selected, status] of [["box", "queued"], ["box", "received"], ["home", "unknown"], ["home", "sending"]] as const) {
      const view: AgentThread = {
        ...thread, channels, selected, recent: undefined, lastActiveAt: stale,
        messages: [{ id: "owner", role: "owner", at: now, status, text: "Anyone there?" }],
      };
      expect(formatThreadLiveness(bot, view, 0, now)).toEqual({ liveness: "idle", text: "しばらく動きなし・6日前" });
    }
  });

  test("cold queue shares chat and active item reads with threads, bots and summary", async () => {
    const token = randomUUID() + randomUUID();
    let chatReads = 0;
    let itemReads = 0;
    let itemOnly = false;
    let clock = now;
    let id = "bot-a";
    let working = true;
    const app = createApp({
      providers: "all", liveEnabled: true, demoMode: false, demoShareEnabled: false, publicUrl: null,
      inboxToken: token, inboxStorePath: null, historyStorePath: null, lexiconPath: null, agentActivityPath: null,
      adapterOptions: { now: () => clock }, agentActivityNow: () => now, allowedHosts: ["127.0.0.1"], botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
      runner: async (args) => {
        const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
        switch (args.slice(0, 2).join(" ")) {
          case "bot list": return ok({ bots: [{ id, name: "Studio" }] });
          case "bot chats":
            chatReads++;
            if (id === "replacement") return ok({ chats: [] });
            return ok({ chats: [
              { id: "home", home: true, state: "working", lastAsked: "Draft", lastActivityAt: recent },
              { id: "side", lastActivityAt: recent + 60_000 },
              { id: "closed", closed: true, lastActivityAt: now },
            ] });
          case "worktree ps": return ok({ worktrees: working ? [true, false].map((botHome) =>
            ({ bot: "Studio", botHome, agents: [{ state: "working" }] })) : [] });
          case "bot item":
            if (args.join(" ").includes("in-progress")) {
              // Asked for on its own: every queue read and poll already brings these items along.
              if (args.includes("in-progress")) itemReads++;
              await Bun.sleep(5);
              if (itemOnly) return ok({ items: [{ number: 202, title: "Check", status: "in-progress", updatedAt: now }] });
            }
            return ok({ items: [], counts: { in_progress: 0 } });
          case "bot work": return ok({ items: [] });
          default: throw Error("Unexpected command");
        }
      },
    });
    const call = async <T>(path: string, body?: object) => {
      const origin = "http://127.0.0.1";
      const response = await app.fetch(new Request(origin + path, {
        method: body ? "POST" : "GET", body: JSON.stringify(body),
        headers: { host: "127.0.0.1", origin, "content-type": "application/json",
          ...(path.startsWith("/api/inbox/") ? { authorization: "Bearer " + token } : { "x-swipedeck-token": app.token }) },
      }));
      expect(response.status).toBe(200);
      return response.json() as Promise<T>;
    };
    const status = async (path = "/api/queue") => (await call<{ bots: BotStatus[] }>(path)).bots[0]!;
    try {
      app.agentActivity.touch("Studio", stale);
      expect(await status()).toMatchObject({ lastActiveAt: recent + 60_000, selfWorking: true, workerCount: 1, led: "in-progress", liveness: "active" });
      expect(chatReads).toBe(1);
      const view = await call<AgentThread>("/api/agent/thread", { agent: "Studio" });
      expect(view.messages).toEqual([]);
      expect(view.working).toBe(true);
      expect(view.channels.find((ch) => ch.key === view.selected)?.working).toBe(true);
      expect(view.lastActiveAt).toBe(recent + 60_000);
      expect(await status("/api/bots")).toMatchObject({ lastActiveAt: recent + 60_000, selfWorking: true, workerCount: 1 });
      working = false;
      expect(await status()).toMatchObject({ lastActiveAt: recent + 60_000, liveness: "active", selfWorking: false, workerCount: 0 });
      expect((await call<InboxHealthResponse>("/api/inbox/health")).agents[0]).toMatchObject({ lastActiveAt: stale, liveness: "idle" });
      expect(chatReads).toBe(1);
      expect(itemReads).toBe(0);
      const inactive = await app.adapter.fingerprint();
      itemOnly = true;
      clock += 13_000;
      const [queued, summary] = await Promise.all([status(), call<{ activeWork: { itemNumber: number }[] }>("/api/summary?mode=live")]);
      const active = { inProgress: 1, led: "in-progress", workerCount: 0, selfWorking: false, liveness: "active", lastActiveAt: now };
      expect(queued).toMatchObject(active);
      expect(summary.activeWork[0]?.itemNumber).toBe(202);
      expect(await status("/api/bots")).toMatchObject(active);
      expect(await app.adapter.fingerprint()).not.toBe(inactive);
      expect(itemReads).toBe(0);
      itemOnly = false;
      clock += 13_000;
      expect(await app.adapter.fingerprint()).toBe(inactive);
      expect(await status()).toMatchObject({ inProgress: 0, led: "idle", lastActiveAt: now });
      id = "replacement";
      expect(await status()).toMatchObject({ lastActiveAt: stale, liveness: "idle" });
      expect(chatReads).toBe(2);
      app.agentActivity.touch("InboxOnly", now);
      expect((await call<AgentThread>("/api/agent/thread", { agent: "InboxOnly" })).lastActiveAt).toBe(now);
      app.agentActivity.touch("Studio", now);
      expect((await call<AgentThread>("/api/agent/thread", { agent: "Studio" })).lastActiveAt).toBe(now);
      expect((await status()).lastActiveAt).toBe(now);
    } finally {
      app.agentActivity.dispose();
      app.inbox?.dispose();
    }
  });
});

describe("GET /api/inbox/health, activity recording, /api/bots, and GET /api/health non-regression", () => {
  function bootTestApp(opts: { dir: string; token: string; now: () => number; providers?: "inbox" | "orca" }) {
    return createApp({
      providers: opts.providers ?? "inbox",
      liveEnabled: true,
      demoMode: false,
      demoShareEnabled: false,
      allowedHosts: buildAllowedHosts("127.0.0.1"),
      publicUrl: null,
      inboxToken: opts.token,
      inboxStorePath: join(opts.dir, "inbox.json"),
      historyStorePath: join(opts.dir, "history.json"),
      inboxChannelsPath: join(opts.dir, "inbox-channels.json"),
      agentActivityPath: join(opts.dir, "agent-activity.json"),
      agentActivityNow: opts.now,
      inboxChatNow: opts.now,
      lexiconPath: null,
      botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
      runner: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, result: { bots: [], items: [] } }), stderr: "" }),
    });
  }

  test("enforces Bearer auth, Host allowlist, method check, and inbox_disabled guard", async () => {
    const dir = makeTmp();
    const secret = "tok_" + randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
    const app = bootTestApp({ dir, token: secret, now: () => 1_766_000_000_000 });

    // Missing Bearer token -> 401
    const rNoAuth = await app.fetch(new Request(`${ORIGIN}/api/inbox/health`, { headers: { host: HOST } }));
    expect(rNoAuth.status).toBe(401);

    // Wrong Bearer token -> 401
    const rWrong = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/health`, {
        headers: { host: HOST, authorization: "Bearer wrong-token-value-12345678901234567890" },
      }),
    );
    expect(rWrong.status).toBe(401);

    // Bad Host -> 403
    const rBadHost = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/health`, {
        headers: { host: "evil.example", authorization: `Bearer ${secret}` },
      }),
    );
    expect(rBadHost.status).toBe(403);

    // Wrong method -> 405 with Allow: GET
    const rPost = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/health`, {
        method: "POST",
        headers: { host: HOST, authorization: `Bearer ${secret}` },
      }),
    );
    expect(rPost.status).toBe(405);
    expect(rPost.headers.get("allow")).toBe("GET");

    // Disabled inbox -> 403 inbox_disabled
    const orcaOnly = bootTestApp({ dir: makeTmp(), token: secret, now: () => 1_766_000_000_000, providers: "orca" });
    const rDisabled = await orcaOnly.fetch(
      new Request(`${ORIGIN}/api/inbox/health`, {
        headers: { host: HOST, authorization: `Bearer ${secret}` },
      }),
    );
    expect(rDisabled.status).toBe(403);
    app.agentActivity.dispose();
    orcaOnly.agentActivity.dispose();
  });

  test("returns strict health schema, tracks all agent endpoints, leaks zero secrets/paths/bodies, and preserves GET /api/health", async () => {
    const dir = makeTmp();
    const secret = "tok_" + randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
    let fakeNow = 1_766_000_000_000;
    const app = bootTestApp({ dir, token: secret, now: () => fakeNow });
    const authHeaders = { host: HOST, authorization: `Bearer ${secret}`, "content-type": "application/json" };

    // 1. Agent A creates an ask (with sensitive-looking body that MUST NOT appear in /api/inbox/health)
    const secretBodyMarker = "SUPER_PRIVATE_ASK_BODY_XYZ_999";
    const createRes = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/asks`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          agent: "Muse",
          title: "Private Release Question",
          question: secretBodyMarker,
          options: [
            { label: "Yes", effect: "Proceed", reversible: true },
            { label: "No", effect: "Wait", reversible: true },
          ],
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string };

    // 2. Agent B polls chat
    fakeNow += 60_000;
    const pollRes = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/chat`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          action: "poll",
          agent: "Grok Bot",
          channelId: "chan-grok-01",
          session: "Private Chat Session",
        }),
      }),
    );
    expect(pollRes.status).toBe(200);

    // 3. Advance 16 minutes: Muse (17m ago) & Grok Bot (16m ago) become idle; TenTen lists asks now -> active
    fakeNow += 16 * 60_000;
    const listRes = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/asks?status=all&agent=TenTen`, {
        headers: { host: HOST, authorization: `Bearer ${secret}` },
      }),
    );
    expect(listRes.status).toBe(200);

    // Substring filter matching an existing ask ("Bot" -> "Grok Bot") must NOT record phantom "Bot" (P2-1).
    const subMatchRes = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/asks?status=all&agent=Mus`, {
        headers: { host: HOST, authorization: `Bearer ${secret}` },
      }),
    );
    expect(subMatchRes.status).toBe(200);

    // 4. Query GET /api/inbox/health
    const healthRes = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/health`, {
        headers: { host: HOST, authorization: `Bearer ${secret}` },
      }),
    );
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("cache-control")).toBe("no-store");
    const rawText = await healthRes.text();
    const health = JSON.parse(rawText) as InboxHealthResponse;

    expect(health.ok).toBe(true);
    expect(health.version).toBe(VERSION);
    expect(health.inboxPending).toBe(1);
    expect(health.serverTime).toBe(fakeNow);
    expect(health.activeThresholdMs).toBe(AGENT_ACTIVE_WINDOW_MS);
    expect(health.webhooks).toEqual({ configured: 0, failing: 0 });
    expect(health.agents.some((a) => a.agent === "Mus")).toBe(false);
    expect(health.agents.map((a) => [a.agent, a.liveness])).toEqual([
      ["TenTen", "active"],
      ["Grok Bot", "idle"],
      ["Muse", "idle"],
    ]);

    // Security invariant: zero tokens, zero paths, zero host/IP, zero message bodies!
    for (const forbidden of [
      secret,
      app.token,
      dir,
      "agent-activity.json",
      "inbox.json",
      "127.0.0.1",
      "localhost",
      secretBodyMarker,
      "Private Release Question",
      "Private Chat Session",
    ]) {
      expect(rawText.includes(forbidden), `response must not contain ${forbidden}`).toBe(false);
    }

    // 5. Muse reads its ask -> transitions back to active!
    const getAskRes = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/asks/${created.id}`, {
        headers: { host: HOST, authorization: `Bearer ${secret}` },
      }),
    );
    expect(getAskRes.status).toBe(200);

    // Also verify /api/bots includes backward-compatible optional lastActiveAt + liveness
    const botsRes = await app.fetch(new Request(`${ORIGIN}/api/bots`, { headers: { host: HOST } }));
    expect(botsRes.status).toBe(200);
    const botsJson = (await botsRes.json()) as { mode: string; bots: BotStatus[] };
    const museBot = botsJson.bots.find((b) => b.name === "Muse");
    const grokBot = botsJson.bots.find((b) => b.name === "Grok Bot");
    expect(museBot?.liveness).toBe("active");
    expect(museBot?.lastActiveAt).toBe(fakeNow);
    expect(grokBot?.liveness).toBe("idle");
    expect(grokBot?.lastActiveAt).toBe(fakeNow - 16 * 60_000);

    // 6. Existing GET /api/health remains intact (no Bearer needed, no extra secrets/paths)
    const legacyRes = await app.fetch(new Request(`${ORIGIN}/api/health`, { headers: { host: HOST } }));
    expect(legacyRes.status).toBe(200);
    const legacyText = await legacyRes.text();
    const legacy = JSON.parse(legacyText) as Record<string, unknown>;
    expect(legacy.version).toBe(VERSION);
    expect(legacy.inboxPending).toBe(1);
    expect(legacy.providers).toEqual({ orca: false, inbox: true });
    expect("agents" in legacy).toBe(false);
    expect(legacyText.includes(secret)).toBe(false);
    expect(legacyText.includes(dir)).toBe(false);

    // 7. Cancel ask + wait endpoint + restart persistence
    const waitRes = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/asks/${created.id}/wait?timeoutMs=0`, {
        headers: { host: HOST, authorization: `Bearer ${secret}` },
      }),
    );
    expect(waitRes.status).toBe(200);

    const cancelRes = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/asks/${created.id}`, {
        method: "DELETE",
        headers: { host: HOST, authorization: `Bearer ${secret}` },
      }),
    );
    expect(cancelRes.status).toBe(200);

    app.agentActivity.dispose();

    // Re-open app from same dataDir -> activity timestamps restored!
    const restarted = bootTestApp({ dir, token: secret, now: () => fakeNow });
    const afterRestartRes = await restarted.fetch(
      new Request(`${ORIGIN}/api/inbox/health`, {
        headers: { host: HOST, authorization: `Bearer ${secret}` },
      }),
    );
    const afterRestart = (await afterRestartRes.json()) as InboxHealthResponse;
    expect(afterRestart.inboxPending).toBe(0);
    expect(afterRestart.agents.find((a) => a.agent === "Muse")?.liveness).toBe("active");
    expect(afterRestart.agents.find((a) => a.agent === "Grok Bot")?.liveness).toBe("idle");
    restarted.agentActivity.dispose();
  });

  test("flushes agent-activity.json on SIGTERM in default server config without webPush or lexiconSync (P1-1)", async () => {
    const dir = makeTmp("sd-u5-sigterm-");
    const secret = "tok_" + randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
    const serverEntry = resolve(import.meta.dir, "../../src/server/index.ts");
    const proc = track(Bun.spawn([process.execPath, ...EXIT_WITH_PARENT, serverEntry], {
      env: {
        ...process.env,
        SWIPEDECK_DATA_DIR: dir,
        SWIPEDECK_HOST: "127.0.0.1",
        SWIPEDECK_PORT: "0",
        SWIPEDECK_PROVIDERS: "inbox",
        SWIPEDECK_INBOX_TOKEN: secret,
        SWIPEDECK_WEB_PUSH_SUBJECT: "",
        SWIPEDECK_LEXICON_SYNC: "0",
        SWIPEDECK_DEMO: "0",
      },
      stdout: "pipe",
      stderr: "pipe",
    }));

    // Read stdout until listening port appears.
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let baseUrl = "";
    const deadline = Date.now() + 10_000;
    try {
      while (Date.now() < deadline && !baseUrl) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const m = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(buf);
        if (m) baseUrl = m[1]!;
      }
      expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

      const authHeaders = { authorization: `Bearer ${secret}` };
      const r1 = await fetch(`${baseUrl}/api/inbox/asks?status=all&agent=SigtermBot`, { headers: authHeaders });
      expect(r1.status).toBe(200);
      const r2 = await fetch(`${baseUrl}/api/inbox/health`, { headers: authHeaders });
      expect(r2.status).toBe(200);
      const h = (await r2.json()) as InboxHealthResponse;
      expect(h.agents.some((a) => a.agent === "SigtermBot")).toBe(true);

      // File should not exist yet (60s throttle); SIGTERM must flush it atomically.
      const activityFile = join(dir, "agent-activity.json");
      expect(existsSync(activityFile)).toBe(false);

      proc.kill("SIGTERM");
      await proc.exited;

      expect(existsSync(activityFile)).toBe(true);
      expect(statSync(activityFile).mode & 0o777).toBe(0o600);
      const saved = JSON.parse(readFileSync(activityFile, "utf8")) as {
        v: number;
        agents: Record<string, { name: string; lastActiveAt: number }>;
      };
      expect(saved.v).toBe(1);
      expect(saved.agents["sigtermbot"]?.name).toBe("SigtermBot");
      expect(saved.agents["sigtermbot"]?.lastActiveAt).toBeGreaterThan(0);
    } finally {
      reader.releaseLock();
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already exited */
      }
    }
  });
});
