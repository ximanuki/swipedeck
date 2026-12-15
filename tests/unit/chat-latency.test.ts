import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { AgentThreadCache } from "../../src/client/agent-thread-cache";
import { canonicalAttachment, OptimisticChatStore } from "../../src/client/agent-optimistic";
import { createApp } from "../../src/server";
import { OrcaChats } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { OrcaAdapter, type RunResult } from "../../src/server/orca-adapter";
import type { AgentThread, ChatSend } from "../../src/shared/agent-chat";

const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });

function makeThread(agent: string, selected: string, texts: string[] = []): AgentThread {
  return {
    ok: true,
    agent,
    selected,
    channels: [{ key: selected, source: "orca", title: "Home", home: true, state: "open" }],
    messages: texts.map((text, i) => ({
      id: `m-${agent}-${i}`,
      role: i % 2 === 0 ? "owner" : "agent",
      text,
      at: 1000 + i * 10,
      status: "received",
    })),
    history: [],
  };
}

describe("Pillar 2: Server TTL cache, singleflight, parallelization & Destination reuse", () => {
  test("OrcaAdapter.fetchBots: TTL hit, expiry, singleflight dedup (N=6 -> 1 CLI call), clone safety, error invalidation", async () => {
    let now = 10_000;
    let botListCalls = 0;
    let shouldFail = false;
    let paused = false;

    const adapter = new OrcaAdapter(
      async (args) => {
        if (args[0] === "bot" && args[1] === "list") {
          botListCalls++;
          await Bun.sleep(25);
          if (shouldFail) return { code: 1, stdout: "", stderr: "boom" };
          return ok({ bots: [{ id: "b1", name: "Forge", paused, chats: { count: 2 } }] });
        }
        throw new Error("unexpected: " + args.join(" "));
      },
      () => null,
      { now: () => now, botsTtlMs: 6_000, from: "test-sender" },
    );

    // N=6 concurrent cold calls -> singleflight coalesces to 1 CLI execution
    const concurrent = await Promise.all(Array.from({ length: 6 }, () => adapter.fetchBots()));
    expect(botListCalls).toBe(1);
    expect(concurrent.every((r) => r.length === 1 && r[0]!.name === "Forge")).toBe(true);

    // Mutating returned object must NOT corrupt cached value
    concurrent[0]![0]!.needsYou = 99;
    const hit = await adapter.fetchBots();
    expect(botListCalls).toBe(1);
    expect(hit[0]!.needsYou).toBe(0);

    // Advance clock past TTL -> refreshes
    now += 6_001;
    paused = true;
    const refreshed = await adapter.fetchBots();
    expect(botListCalls).toBe(2);
    expect(refreshed[0]!.paused).toBe(true);

    // Error clears cache and is never cached
    now += 6_001;
    shouldFail = true;
    await expect(adapter.fetchBots()).rejects.toThrow();
    expect(botListCalls).toBe(3);
    expect(adapter.peekCachedBots()).toBeNull();

    shouldFail = false;
    paused = false;
    const recovered = await adapter.fetchBots();
    expect(botListCalls).toBe(4);
    expect(recovered[0]!.paused).toBe(false);
  });

  test("OrcaChats.list: cold parallelizes bot list + bot chats, singleflights N=5, caches with per-card matches, and invalidates on pause/queue/error", async () => {
    let now = 20_000;
    let botListCalls = 0;
    let botChatsCalls = 0;
    let paused = false;
    let chatsFail = false;
    const starts: Array<{ cmd: string; t: number }> = [];

    const runner = async (args: string[]): Promise<RunResult> => {
      const cmd = args.slice(0, 2).join(" ");
      starts.push({ cmd, t: performance.now() });
      if (cmd === "bot list") {
        botListCalls++;
        await Bun.sleep(60);
        return ok({ bots: [{ id: "b-forge", name: "Forge", paused, chats: { count: 2 } }] });
      }
      if (cmd === "bot chats") {
        botChatsCalls++;
        await Bun.sleep(60);
        if (chatsFail) return { code: 1, stdout: "", stderr: "unavailable" };
        return ok({
          bot: "Forge",
          chats: [
            { id: "c-home", title: "Home", home: true },
            { id: "c-side", title: "Review", home: false },
          ],
        });
      }
      if (cmd === "bot item") {
        return ok({ items: [], counts: { needs_you: 0, in_progress: 0 } });
      }
      if (cmd === "worktree ps") {
        return ok({ worktrees: [] });
      }
      throw new Error("unexpected: " + args.join(" "));
    };

    const adapter = new OrcaAdapter(runner, () => null, { now: () => now, botsTtlMs: 8_000, from: "test-sender" });
    const chats = new OrcaChats(adapter, runner, null, { now: () => now, chatsTtlMs: 8_000 });

    // Cold parallelization: both 60ms CLI calls start together (< 105ms total vs 120ms+ serial)
    const t0 = performance.now();
    const res5 = await Promise.all(Array.from({ length: 5 }, () => chats.list("Forge")));
    const elapsed = performance.now() - t0;
    expect(botListCalls).toBe(1);
    expect(botChatsCalls).toBe(1);
    expect(res5[0]).toHaveLength(2);
    expect(elapsed).toBeLessThan(115);

    // Cache hit preserves per-card `matches` verification
    const { chatReference } = await import("../../src/server/orca-adapter");
    const sideCard = {
      id: "orca:Forge:1",
      chatRef: chatReference("Forge", "c-side"),
    } as any;
    const otherCard = {
      id: "orca:Forge:2",
      chatRef: chatReference("Forge", "c-unknown"),
    } as any;
    const hitSide = await chats.list("Forge", sideCard);
    const hitOther = await chats.list("Forge", otherCard);
    expect(botListCalls).toBe(1);
    expect(botChatsCalls).toBe(1);
    expect(hitSide.filter((d) => d.matches).map((d) => d.chatId)).toEqual(["c-side"]);
    expect(hitOther.filter((d) => d.matches)).toEqual([]);

    // Pause detected via fingerprint() immediately invalidates OrcaChats cache
    paused = true;
    await adapter.fingerprint();
    expect(chats.hasFreshCache("Forge")).toBe(false);
    const afterPause = await chats.list("Forge");
    expect(afterPause[0]!.channel.state).toBe("paused");
    expect(botChatsCalls).toBe(2);

    // Queue update invalidates OrcaChats cache
    paused = false;
    await adapter.fetchQueue();
    expect(chats.hasFreshCache("Forge")).toBe(false);
    const afterResume = await chats.list("Forge");
    expect(afterResume[0]!.channel.state).toBe("open");

    // Error invalidates cache and does not cache failure
    now += 8_001;
    chatsFail = true;
    await expect(chats.list("Forge")).rejects.toThrow("unavailable");
    expect(chats.hasFreshCache("Forge")).toBe(false);
    chatsFail = false;
    const recovered = await chats.list("Forge");
    expect(recovered).toHaveLength(2);
  });

  test("AgentChat.send: reuses cached Destination (0 pre-send lookup CLI calls), falls back once on chat_rejected, and never retries 504 send_unknown", async () => {
    let now = 50_000;
    let sendMode: "ok" | "reject-once" | "reject-closed" | "timeout" = "ok";
    let sendAttempts = 0;
    let paused = false;
    let chats = [{ id: "c-home", title: "Home", home: true }];
    const calls: string[][] = [];

    const app = createApp({
      liveEnabled: true,
      demoMode: false,
      demoShareEnabled: false,
      providers: "orca",
      publicUrl: null,
      allowedHosts: ["127.0.0.1"],
      lexiconPath: null,
      historyStorePath: null,
      inboxStorePath: null,
      botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
      mediaPolicy: { roots: [], denied: [] },
      adapterOptions: { now: () => now, botsTtlMs: 8_000, from: "test-sender" },
      chatCacheTtlMs: 8_000,
      runner: async (args) => {
        calls.push(args);
        const cmd = args.slice(0, 2).join(" ");
        if (cmd === "bot list") return ok({ bots: [{ id: "b1", name: "Forge", paused }] });
        if (cmd === "bot chats") return ok({ bot: "Forge", chats });
        if (cmd === "agent read") return ok({ orcaSessionId: args[2], kind: "chat", state: "done", entries: [] });
        if (cmd === "agent send") {
          sendAttempts++;
          if (sendMode === "timeout") return { code: 1, timedOut: true, stdout: "", stderr: "" };
          if (sendMode === "reject-closed") {
            paused = true;
            return ok({ status: "refused", code: "bot_paused" });
          }
          if (sendMode === "reject-once" && sendAttempts === 1) {
            return ok({ status: "refused", code: "stale_route" });
          }
          return ok({ status: "accepted", receipt: { requestId: `r-${sendAttempts}` } });
        }
        throw new Error("unexpected: " + args.join(" "));
      },
    });

    const post = async (path: string, body: unknown, method = "POST") => {
      const res = await app.fetch(
        new Request("http://127.0.0.1" + path, {
          method,
          headers: {
            host: "127.0.0.1",
            origin: "http://127.0.0.1",
            "content-type": "application/json",
            "x-swipedeck-token": app.token,
          },
          body: JSON.stringify(body),
        }),
      );
      return { status: res.status, data: (await res.json()) as any };
    };

    // 1. Open thread (warms cache)
    const thread = (await post("/api/agent/thread", { agent: "Forge" })).data as AgentThread;
    const channel = thread.selected!;
    const callsBeforeSend = calls.length;

    // 2. Send reuses cached Destination: ZERO `bot list` or `bot chats` calls!
    const s1 = await post("/api/agent/message", {
      agent: "Forge",
      channel,
      text: "cached send",
      requestId: randomUUID(),
      confirmSend: true,
    });
    expect(s1.status).toBe(200);
    const sendCalls1 = calls.slice(callsBeforeSend).map((a) => a.slice(0, 2).join(" "));
    expect(sendCalls1).not.toContain("bot list");
    expect(sendCalls1).not.toContain("bot chats");
    expect(sendCalls1).toContain("agent send");

    // 3. Stale cached Destination hits chat_rejected -> auto-invalidates, re-resolves, retries ONCE and succeeds!
    sendAttempts = 0;
    sendMode = "reject-once";
    const callsBeforeRetry = calls.length;
    const s2 = await post("/api/agent/message", {
      agent: "Forge",
      channel,
      text: "fallback recovery",
      requestId: randomUUID(),
      confirmSend: true,
    });
    expect(s2.status).toBe(200);
    expect(s2.data.message.status).toBe("accepted");
    expect(sendAttempts).toBe(2);
    const retryCmds = calls.slice(callsBeforeRetry).map((a) => a.slice(0, 2).join(" "));
    expect(retryCmds).toContain("bot list");
    expect(retryCmds).toContain("bot chats");

    // 4. Stale cached Destination hits chat_rejected AND fresh lookup sees paused -> fails closed 409 with NO retry send!
    sendAttempts = 0;
    sendMode = "reject-closed";
    const s3 = await post("/api/agent/message", {
      agent: "Forge",
      channel,
      text: "now paused",
      requestId: randomUUID(),
      confirmSend: true,
    });
    expect(s3.status).toBe(409);
    expect(s3.data.code).toBe("chat_closed");
    expect(sendAttempts).toBe(1);

    // 5. Settings change (PUT /api/rail-prefs) invalidates cache immediately
    paused = false;
    await post("/api/agent/thread", { agent: "Forge" }); // re-warm
    const prefsRes = await post("/api/rail-prefs", { v: 1, order: ["Forge"], hidden: [] }, "PUT");
    expect(prefsRes.status).toBe(200);
    expect(app.adapter.peekCachedBots()).toBeNull();

    // 6. 504 send_unknown NEVER retries agent send (exactly 1 attempt)
    await post("/api/agent/thread", { agent: "Forge" }); // warm cache
    sendAttempts = 0;
    sendMode = "timeout";
    const s4 = await post("/api/agent/message", {
      agent: "Forge",
      channel,
      text: "ambiguous timeout",
      requestId: randomUUID(),
      confirmSend: true,
    });
    expect(s4.status).toBe(504);
    expect(s4.data.code).toBe("send_unknown");
    expect(sendAttempts).toBe(1);
    app.inbox?.dispose();
  });
});

describe("Pillar 1: Client AgentThreadCache (SWR memory cache, isolation, LRU, race safety)", () => {
  test("hits 0ms on repeat open, isolates card opens from rail default, enforces LRU & maxAge, blocks stale out-of-order writes", () => {
    let now = 1000;
    const cache = new AgentThreadCache({ maxEntries: 3, maxAgeMs: 10_000, now: () => now });

    const homeKey = "a".repeat(32);
    const sideKey = "b".repeat(32);
    const otherKey = "c".repeat(32);

    const homeThread = makeThread("Forge", homeKey, ["hello home"]);
    cache.set("live", { agent: "Forge" }, homeThread, 2);

    // Repeat rail open hits immediately
    const hit = cache.get("live", { agent: "Forge" });
    expect(hit?.selected).toBe(homeKey);
    expect(hit?.messages[0]?.text).toBe("hello home");

    // Card open MUST NOT fall back to generic rail default cache (preserves card target verification!)
    expect(cache.get("live", { agent: "Forge", cardId: "orca:Forge:12", eventId: "ev1" })).toBeUndefined();

    // Card open caches strictly under exact (agent, cardId, eventId)
    const sideThread = makeThread("Forge", sideKey, ["card side"]);
    cache.set("live", { agent: "Forge", cardId: "orca:Forge:12", eventId: "ev1" }, sideThread, 3);
    expect(cache.get("live", { agent: "Forge", cardId: "orca:Forge:12", eventId: "ev1" })?.selected).toBe(sideKey);
    expect(cache.get("live", { agent: "Forge", cardId: "orca:Forge:12", eventId: "ev2" })).toBeUndefined();

    // Older out-of-order response (seq 1 < seq 2) NEVER overwrites newer cached thread
    const staleHome = makeThread("Forge", homeKey, ["stale old message"]);
    cache.set("live", { agent: "Forge" }, staleHome, 1);
    expect(cache.get("live", { agent: "Forge" })?.messages[0]?.text).toBe("hello home");

    // Cross-bot mismatch payload is rejected
    cache.set("live", { agent: "OtherBot" }, makeThread("Forge", otherKey, ["bleed"]), 10);
    expect(cache.get("live", { agent: "OtherBot" })).toBeUndefined();

    // Upsert confirmed message updates cached snapshot without duplicates
    cache.upsertMessage("live", "Forge", sideKey, {
      id: "msg-new-1",
      role: "owner",
      text: "just sent",
      at: 2000,
      status: "accepted",
    });
    cache.upsertMessage("live", "Forge", sideKey, {
      id: "msg-new-1",
      role: "owner",
      text: "just sent",
      at: 2000,
      status: "received",
    });
    const updatedSide = cache.get("live", { agent: "Forge", cardId: "orca:Forge:12", eventId: "ev1" })!;
    expect(updatedSide.messages.filter((m) => m.id === "msg-new-1")).toHaveLength(1);
    expect(updatedSide.messages.find((m) => m.id === "msg-new-1")?.status).toBe("received");

    // LRU cap respected
    expect(cache.size).toBeLessThanOrEqual(3);

    // P2-1: upsertMessage advances rec.seq so an older in-flight read() cannot overwrite confirmed message
    const seqCache = new AgentThreadCache({ maxEntries: 8, maxAgeMs: 10_000, now: () => now });
    seqCache.set("live", { agent: "Forge" }, makeThread("Forge", homeKey, ["initial"]), 1);
    // Suppose SWR reopen starts read() with seq=2, user sends M1 -> confirms at seq=3
    seqCache.upsertMessage(
      "live",
      "Forge",
      homeKey,
      { id: "m-post-send", role: "owner", text: "confirmed while read in flight", at: 3000, status: "accepted" },
      3,
    );
    // Late read() from seq=2 returns pre-M1 snapshot -> MUST NOT overwrite!
    seqCache.set("live", { agent: "Forge" }, makeThread("Forge", homeKey, ["initial"]), 2);
    const afterLateRead = seqCache.get("live", { agent: "Forge" })!;
    expect(afterLateRead.messages.some((m) => m.id === "m-post-send")).toBe(true);

    // Expiry after maxAgeMs
    now += 10_001;
    expect(cache.get("live", { agent: "Forge", cardId: "orca:Forge:12", eventId: "ev1" })).toBeUndefined();
  });
});

describe("Pillar 3: Client OptimisticChatStore (rapid sends, dedup, false-failure guard, ObjectURL cleanup)", () => {
  const payload = (id: string, text: string, attachmentIds?: string[]): ChatSend => ({
    agent: "Forge",
    channel: "a".repeat(32),
    text,
    requestId: id,
    confirmSend: true,
    ...(attachmentIds ? { attachmentIds } : {}),
  });

  test("rapid consecutive sends keep strict order, reconcile to 0 duplicates, and revoke owned ObjectURLs", () => {
    let now = 5000;
    const revoked: string[] = [];
    const store = new OptimisticChatStore({ now: () => now, revokeObjectUrl: (u) => revoked.push(u) });
    const k = '["live","Forge","' + "a".repeat(32) + '"]';

    const e1 = store.addSending({
      channelKey: k,
      payload: payload("req-1", "1通目", ["0".repeat(32)]),
      attachments: [{ id: "0".repeat(32), name: "shot.png", mime: "image/png", kind: "image", size: 120, url: "blob:local-1" }],
      ownedObjectUrls: ["blob:local-1"],
      lastKnownAt: 4990,
    });
    const e2 = store.addSending({
      channelKey: k,
      payload: payload("req-2", "2通目"),
      lastKnownAt: 4990,
    });
    const e3 = store.addSending({
      channelKey: k,
      payload: payload("req-3", "3通目"),
      lastKnownAt: 4990,
    });

    // Strict monotonic order even with identical clock tick
    expect(e1.at).toBeLessThan(e2.at);
    expect(e2.at).toBeLessThan(e3.at);
    expect(store.merge(k, []).map((m) => [m.id, m.status])).toEqual([
      ["req-1", "sending"],
      ["req-2", "sending"],
      ["req-3", "sending"],
    ]);

    // Confirm #1 -> revokes blob:local-1 and leaves 0 duplicates when server includes req-1
    store.confirm(k, "req-1");
    expect(revoked).toEqual(["blob:local-1"]);
    const mergedAfter1 = store.merge(k, [
      { id: "req-1", role: "owner", text: "1通目", at: e1.at, status: "accepted" },
    ]);
    expect(mergedAfter1.map((m) => [m.id, m.status])).toEqual([
      ["req-1", "accepted"],
      ["req-2", "sending"],
      ["req-3", "sending"],
    ]);

    // Background poll brings req-2 + req-3 -> auto-reconciled with zero duplicate bubbles
    const mergedAll = store.merge(k, [
      { id: "req-1", role: "owner", text: "1通目", at: e1.at, status: "received" },
      { id: "req-2", role: "owner", text: "2通目", at: e2.at, status: "accepted" },
      { id: "req-3", role: "owner", text: "3通目", at: e3.at, status: "accepted" },
    ]);
    expect(mergedAll).toHaveLength(3);
    expect(mergedAll.map((m) => m.id)).toEqual(["req-1", "req-2", "req-3"]);
    expect(store.hasAnyUnsent()).toBe(false);
  });

  test("false-failure prevention: uncertain (504 send_unknown) never becomes failed and deduplicates on sync; clear failure supports recovery", () => {
    const store = new OptimisticChatStore({ now: () => 9000, revokeObjectUrl: () => {} });
    const k = '["live","Forge","' + "a".repeat(32) + '"]';

    // 504 send_unknown -> uncertain (rendered as status: "unknown", NEVER "failed")
    store.addSending({ channelKey: k, payload: payload("req-amb", "重要送信") });
    store.markUncertain(k, "req-amb");
    const mergedUncertain = store.merge(k, []);
    expect(mergedUncertain).toHaveLength(1);
    expect(mergedUncertain[0]!.status).toBe("unknown");
    expect(store.hasUncertain(k)).toBe(true);

    // Server sync returns the persisted unknown row -> still 1 bubble (0 duplicates)
    const mergedServerUnknown = store.merge(k, [
      { id: "req-amb", role: "owner", text: "重要送信", at: 9000, status: "unknown" },
    ]);
    expect(mergedServerUnknown).toHaveLength(1);
    expect(mergedServerUnknown[0]!.status).toBe("unknown");

    // Clear 4xx/502 refusal -> failed state with payload preserved for draft recovery
    store.addSending({ channelKey: k, payload: payload("req-fail", "再送できる文面") });
    store.markFailed(k, "req-fail", "bad_message");
    const mergedFail = store.merge(k, []);
    expect(mergedFail).toHaveLength(1);
    expect(mergedFail[0]!.status).toBe("failed");
    expect(mergedFail[0]!.payload?.text).toBe("再送できる文面");

    // When user re-sends recovered draft, matching failed bubble is cleaned up cleanly
    store.removeMatchingFailed(k, "再送できる文面");
    expect(store.merge(k, [])).toHaveLength(0);
  });

  test("P1-1: mid-send server `sending` row never deletes local optimistic entry or revokes ObjectURLs; subsequent 502 marks failed cleanly", () => {
    const revoked: string[] = [];
    const store = new OptimisticChatStore({ now: () => 12_000, revokeObjectUrl: (u) => revoked.push(u) });
    const k = '["live","Forge","' + "a".repeat(32) + '"]';
    const attId = "1".repeat(32);

    store.addSending({
      channelKey: k,
      payload: payload("req-mid-1", "裏ポーリング競合テスト", [attId]),
      attachments: [{ id: attId, name: "pic.png", mime: "image/png", kind: "image", size: 200, url: "blob:mid-live-1" }],
      serverAttachments: [{ id: attId, name: "pic.png", mime: "image/png", kind: "image", size: 200, url: `/api/agent/attachment/${attId}` }],
      ownedObjectUrls: ["blob:mid-live-1"],
    });

    // Mid-send poll returns the server's tentative `status: "sending"` row
    const serverSending = [{ id: "req-mid-1", role: "owner" as const, text: "裏ポーリング競合テスト", at: 12_001, status: "sending" as const }];
    const reconciled = store.reconcile(k, serverSending);
    expect(reconciled.confirmedIds).toEqual([]);
    expect(store.hasSending(k)).toBe(true);
    expect(store.hasAnyUnsent()).toBe(true);
    expect(revoked).toEqual([]);

    // merge() skips duplicate server `sending` row and preserves local optimistic bubble + blob preview
    const mergedMid = store.merge(k, serverSending);
    expect(mergedMid).toHaveLength(1);
    expect(mergedMid[0]!.optimistic).toBe(true);
    expect(mergedMid[0]!.status).toBe("sending");
    expect(mergedMid[0]!.attachments?.[0]?.url).toBe("blob:mid-live-1");

    // POST subsequently fails with 502 -> markFailed succeeds (entry still alive!) and survives next poll
    const failed = store.markFailed(k, "req-mid-1", "chat_rejected");
    expect(failed?.status).toBe("failed");
    const mergedAfterFail = store.merge(k, []);
    expect(mergedAfterFail).toHaveLength(1);
    expect(mergedAfterFail[0]!.status).toBe("failed");
  });

  test("P1-2: failed live image recovery / resend uses canonical server URL, never revoked blob: ObjectURL", () => {
    const revoked: string[] = [];
    const store = new OptimisticChatStore({ now: () => 15_000, revokeObjectUrl: (u) => revoked.push(u) });
    const k = '["live","Forge","' + "a".repeat(32) + '"]';
    const attId = "2".repeat(32);

    store.addSending({
      channelKey: k,
      payload: payload("req-img-fail", "画像再送テスト", [attId]),
      attachments: [{ id: attId, name: "photo.png", mime: "image/png", kind: "image", size: 300, url: "blob:ephemeral-99" }],
      serverAttachments: [{ id: attId, name: "photo.png", mime: "image/png", kind: "image", size: 300, url: `/api/agent/attachment/${attId}` }],
      ownedObjectUrls: ["blob:ephemeral-99"],
    });
    store.markFailed(k, "req-img-fail", "chat_rejected");

    const liveRecovered = store.getRecoveryAttachments(k, "req-img-fail", true);
    expect(liveRecovered).toHaveLength(1);
    expect(liveRecovered[0]!.url).toBe(`/api/agent/attachment/${attId}`);
    expect(liveRecovered[0]!.url?.startsWith("blob:")).toBe(false);

    // Removing the failed entry revokes the blob URL, while recovered canonical URL stays valid
    store.remove(k, "req-img-fail");
    expect(revoked).toEqual(["blob:ephemeral-99"]);
    expect(liveRecovered[0]!.url).toBe(`/api/agent/attachment/${attId}`);

    // Fallback normalizer also strips blob: in live mode and preserves blob: in demo mode
    const blobAtt = { id: attId, name: "a.png", mime: "image/png", kind: "image" as const, size: 10, url: "blob:x" };
    expect(canonicalAttachment(blobAtt, true).url).toBe(`/api/agent/attachment/${attId}`);
    expect(canonicalAttachment(blobAtt, false).url).toBe("blob:x");
  });
});
