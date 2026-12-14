// Unit tests for Item #373: external agent first-contact ordering, rail preferences merge,
// hidden-bot temporary reappearance safety rule, atomic 0o600 persistence, validation, and API sync.

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  collectRailBots,
  defaultRailPrefs,
  mergeRailOrder,
  moveRailAgent,
  RAIL_PREFS_MAX_BYTES,
  RAIL_PREFS_MAX_ITEMS,
  reorderRailAgent,
  resolveRailEntries,
  sanitizeRailPrefs,
  toggleRailAgentHidden,
  validateRailPrefsInput,
} from "../../src/shared/rail-prefs";
import type { BotStatus } from "../../src/shared/types";
import { BotAvatars } from "../../src/server/bot-avatars";
import { createApp } from "../../src/server/index";
import { RailPrefsStore } from "../../src/server/rail-prefs";
import { DeckState } from "../../src/client/state";

const temps: string[] = [];
function tempDir(prefix = "swipedeck-rail-prefs-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function mkOrcaBot(name: string, extra: Partial<BotStatus> = {}): BotStatus {
  return {
    id: `orca-${name.toLowerCase()}`,
    name,
    paused: false,
    chats: 1,
    needsYou: 0,
    inProgress: 0,
    led: "idle",
    ...extra,
  };
}

function mkInboxBot(name: string, needsYou = 1, extra: Partial<BotStatus> = {}): BotStatus {
  return {
    id: `inbox:${name}`,
    name,
    paused: false,
    chats: 0,
    needsYou,
    inProgress: 0,
    led: needsYou > 0 ? "needs-you" : "idle",
    ...extra,
  };
}

describe("external agent first-contact ordering & normalization", () => {
  test("places Orca bots first in original order, then external agents by earliest firstSeenAt ascending", () => {
    const bots = collectRailBots({
      baseBots: [mkOrcaBot("BotB"), mkOrcaBot("BotA"), mkInboxBot("Cursor", 1)],
      sightings: [
        { agent: "Cursor", at: 3000 },
        { agent: "Claude Code", at: 4000 },
        { agent: "Claude Code", at: 1000 }, // earliest sighting moves Claude Code ahead of Codex & Cursor
        { agent: "Codex", at: 2000 },
        { agent: "Codex", at: 5000 },
      ],
    });

    expect(bots.map((b) => b.name)).toEqual(["BotB", "BotA", "Claude Code", "Codex", "Cursor"]);
    expect(bots.slice(0, 2).every((b) => b.origin === "orca" && b.offline === false)).toBe(true);
    expect(bots[2]).toMatchObject({ name: "Claude Code", origin: "external", firstSeenAt: 1000, offline: true, needsYou: 0 });
    expect(bots[3]).toMatchObject({ name: "Codex", origin: "external", firstSeenAt: 2000, offline: true, needsYou: 0 });
    expect(bots[4]).toMatchObject({ name: "Cursor", origin: "external", firstSeenAt: 3000, offline: false, needsYou: 1 });
  });

  test("deduplicates case-insensitively with whitespace trim and avoids colliding with Orca bots", () => {
    const bots = collectRailBots({
      baseBots: [mkOrcaBot("BotA"), mkInboxBot("Cursor", 1)],
      sightings: [
        { agent: "  bota  ", at: 500 }, // collides with Orca BotA -> skipped
        { agent: "  claude code ", at: 1500 },
        { agent: "Claude Code", at: 1000 }, // earlier timestamp wins casing & firstSeenAt
        { agent: "CURSOR", at: 2000 }, // active inbox bot casing ("Cursor") preserved
        { agent: "../bad-name", at: 100 }, // invalid bot name ignored
      ],
    });

    expect(bots.map((b) => b.name)).toEqual(["BotA", "Claude Code", "Cursor"]);
    expect(bots[1]!.firstSeenAt).toBe(1000);
    expect(bots[2]!.firstSeenAt).toBe(2000);
    expect(bots[2]!.offline).toBe(false);
  });
});

describe("custom rail order merge & reset", () => {
  test("merges saved order -> newly-appeared Orca bots -> newly-appeared external agents in first-contact order", () => {
    const defaultBots = collectRailBots({
      baseBots: [mkOrcaBot("BotA"), mkOrcaBot("BotB"), mkOrcaBot("BotC")],
      sightings: [
        { agent: "Claude Code", at: 1000 },
        { agent: "Codex", at: 2000 },
        { agent: "Cursor", at: 3000 },
      ],
    });

    // User saved Cursor first, then BotB, plus a stale removed bot name.
    const merged = mergeRailOrder(defaultBots, { order: ["Cursor", "RemovedBot", "botb"] });
    expect(merged.map((b) => b.name)).toEqual([
      "Cursor", // saved #1
      "BotB", // saved #2 (case-insensitive match)
      "BotA", // new Orca #1
      "BotC", // new Orca #2
      "Claude Code", // new external #1 (earliest)
      "Codex", // new external #2
    ]);

    // Default reset (empty order) restores Orca default -> external first-contact order.
    const reset = mergeRailOrder(defaultBots, defaultRailPrefs());
    expect(reset.map((b) => b.name)).toEqual(["BotA", "BotB", "BotC", "Claude Code", "Codex", "Cursor"]);
  });

  test("moveRailAgent, reorderRailAgent and toggleRailAgentHidden produce clean deterministic updates", () => {
    const names = ["BotA", "BotB", "Claude Code", "Cursor"];
    expect(moveRailAgent(names, "Claude Code", -1)).toEqual(["BotA", "Claude Code", "BotB", "Cursor"]);
    expect(moveRailAgent(names, "BotA", -1)).toEqual(names);
    expect(moveRailAgent(names, "Cursor", 1)).toEqual(names);

    expect(reorderRailAgent(names, 3, 0)).toEqual(["Cursor", "BotA", "BotB", "Claude Code"]);
    expect(reorderRailAgent(names, 0, 2)).toEqual(["BotB", "Claude Code", "BotA", "Cursor"]);
    expect(reorderRailAgent(names, 1, 1)).toEqual(names);
    expect(reorderRailAgent(names, -1, 2)).toEqual(names);
    expect(reorderRailAgent(names, 1, 99)).toEqual(names);

    const h1 = toggleRailAgentHidden([], "BotB");
    expect(h1).toEqual(["BotB"]);
    expect(toggleRailAgentHidden(h1, "botb")).toEqual([]);
  });
});

describe("hidden bot safety temporary reappearance rule", () => {
  test("hidden && pending === 0 stays hidden; hidden && pending > 0 temporarily reappears; returns hidden when pending === 0", () => {
    const bots = collectRailBots({
      baseBots: [mkOrcaBot("BotA"), mkOrcaBot("BotB")],
      sightings: [{ agent: "Claude Code", at: 1000 }],
    });
    const prefs = { order: [], hidden: ["BotB", "Claude Code"] };

    // Pending = 0 -> both hidden bots stay out of top rail, still present in Settings list.
    const r0 = resolveRailEntries(bots, {}, prefs);
    expect(r0.all.map((e) => [e.bot.name, e.hidden, e.temporarilyVisible, e.visibleInRail])).toEqual([
      ["BotA", false, false, true],
      ["BotB", true, false, false],
      ["Claude Code", true, false, false],
    ]);
    expect(r0.visible.map((e) => e.bot.name)).toEqual(["BotA"]);

    // Pending arrives for hidden BotB and hidden Claude Code -> both temporarily visible with count.
    const r1 = resolveRailEntries(bots, { BotB: 2, "Claude Code": 1 }, prefs);
    expect(r1.visible.map((e) => [e.bot.name, e.count, e.hidden, e.temporarilyVisible])).toEqual([
      ["BotA", 0, false, false],
      ["BotB", 2, true, true],
      ["Claude Code", 1, true, true],
    ]);

    // Once pending is cleared back to 0 -> both hidden bots automatically disappear from top rail again.
    const r2 = resolveRailEntries(bots, { BotB: 0, "Claude Code": 0 }, prefs);
    expect(r2.visible.map((e) => e.bot.name)).toEqual(["BotA"]);
    expect(r2.all.find((e) => e.bot.name === "BotB")?.temporarilyVisible).toBe(false);
    expect(r2.all.find((e) => e.bot.name === "BotB")?.hidden).toBe(true);
  });

  test("resolveRailEntries aggregates case-variant and trimmed agent counts consistently", () => {
    const bots = collectRailBots({
      baseBots: [mkOrcaBot("BotA")],
      sightings: [{ agent: "Claude Code", at: 1000 }],
    });
    const prefs = { order: [], hidden: ["claude code"] };
    const resolved = resolveRailEntries(bots, { "claude code": 1, "  CLAUDE CODE  ": 2, BotA: 0 }, prefs);
    const claude = resolved.all.find((e) => e.bot.name === "Claude Code")!;
    expect(claude.count).toBe(3);
    expect(claude.hidden).toBe(true);
    expect(claude.temporarilyVisible).toBe(true);
    expect(claude.visibleInRail).toBe(true);
    expect(claude.offline).toBe(false);
  });

  test("DeckState integrates railPrefs for both visible rail and ALL deck", () => {
    const state = new DeckState();
    const bots = collectRailBots({
      baseBots: [mkOrcaBot("BotA"), mkOrcaBot("BotB")],
      sightings: [{ agent: "Claude Code", at: 1000 }],
    });
    state.load([], bots, "live");
    state.setRailPrefs({ v: 1, order: ["Claude Code", "BotA", "BotB"], hidden: ["BotB"], updatedAt: 100 });
    expect(state.botRailEntries().map((e) => e.bot.name)).toEqual(["Claude Code", "BotA"]);
    expect(state.allRailEntries().map((e) => e.bot.name)).toEqual(["Claude Code", "BotA", "BotB"]);
  });
});

describe("rail-prefs.json atomic persistence, 0o600 permissions, validation & recovery", () => {
  test("persists atomically with 0o600 mode and reloads cleanly", () => {
    const dir = tempDir();
    const file = join(dir, "nested", "rail-prefs.json");
    const store = new RailPrefsStore({ path: file, now: () => 1_700_000_000_000 });
    const saved = store.set({
      v: 1,
      order: ["Cursor", "BotA", "cursor"],
      hidden: ["BotB"],
      extraUnknownKey: "must-be-stripped",
    });

    expect(saved).toEqual({
      v: 1,
      order: ["Cursor", "BotA"],
      hidden: ["BotB"],
      updatedAt: 1_700_000_000_000,
    });
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const rawText = readFileSync(file, "utf8");
    expect(rawText.includes("extraUnknownKey")).toBe(false);

    // Reload from disk in a fresh store instance.
    const reloaded = new RailPrefsStore({ path: file });
    expect(reloaded.get()).toEqual(saved);
  });

  test("safely recovers from corrupt JSON, oversized file, wrong type, and symlinks", () => {
    const dir = tempDir();

    // 1. Corrupt JSON -> moved aside, falls back to default
    const corrupt = join(dir, "corrupt.json");
    writeFileSync(corrupt, "{not valid json", "utf8");
    const s1 = new RailPrefsStore({ path: corrupt, now: () => 42 });
    expect(s1.get()).toEqual(defaultRailPrefs());
    expect(readdirSync(dir).some((f) => f.startsWith("corrupt.json.unreadable-"))).toBe(true);

    // 2. Oversized file -> moved aside, falls back to default
    const huge = join(dir, "huge.json");
    writeFileSync(huge, JSON.stringify({ v: 1, order: ["BotA"], hidden: [], pad: "x".repeat(RAIL_PREFS_MAX_BYTES + 100) }), "utf8");
    const s2 = new RailPrefsStore({ path: huge, now: () => 43 });
    expect(s2.get()).toEqual(defaultRailPrefs());

    // 3. Wrong top-level type (array) -> moved aside, falls back to default
    const arr = join(dir, "arr.json");
    writeFileSync(arr, "[]", "utf8");
    const s3 = new RailPrefsStore({ path: arr, now: () => 44 });
    expect(s3.get()).toEqual(defaultRailPrefs());

    // 4. Symlink on load -> moved aside / never followed to target
    const target = join(dir, "secret.json");
    writeFileSync(target, JSON.stringify({ v: 1, order: ["BotA"], hidden: [] }), "utf8");
    const link = join(dir, "link.json");
    symlinkSync(target, link);
    const s4 = new RailPrefsStore({ path: link, now: () => 45 });
    expect(s4.get()).toEqual(defaultRailPrefs());
    expect(existsSync(target)).toBe(true);

    // 5. Unknown keys on disk are safely stripped on load
    const extraFile = join(dir, "extra.json");
    writeFileSync(extraFile, JSON.stringify({ v: 1, order: ["BotA", 99, "../evil"], hidden: ["BotB"], rogue: true }), "utf8");
    chmodSync(extraFile, 0o600);
    const s5 = new RailPrefsStore({ path: extraFile });
    expect(s5.get()).toEqual({ v: 1, order: ["BotA"], hidden: ["BotB"], updatedAt: 0 });
  });

  test("strict PUT payload validator rejects bad shapes, bad names, bad version, and > max items", () => {
    expect(validateRailPrefsInput(null).ok).toBe(false);
    expect(validateRailPrefsInput([]).ok).toBe(false);
    expect(validateRailPrefsInput({ order: "BotA", hidden: [] }).ok).toBe(false);
    expect(validateRailPrefsInput({ order: [], hidden: null }).ok).toBe(false);
    expect(validateRailPrefsInput({ order: [123], hidden: [] }).ok).toBe(false);
    expect(validateRailPrefsInput({ order: ["../etc/passwd"], hidden: [] }).ok).toBe(false);
    expect(validateRailPrefsInput({ v: 2, order: [], hidden: [] }).ok).toBe(false);
    expect(
      validateRailPrefsInput({
        order: Array.from({ length: RAIL_PREFS_MAX_ITEMS + 1 }, (_, i) => `Bot${i}`),
        hidden: [],
      }).ok,
    ).toBe(false);

    // Unknown keys are safely ignored while valid fields pass.
    const valid = validateRailPrefsInput({ order: ["BotA", "Claude Code"], hidden: ["BotA"], ignoredKey: 123 });
    expect(valid).toEqual({ ok: true, order: ["BotA", "Claude Code"], hidden: ["BotA"] });
    expect(sanitizeRailPrefs({ order: ["BotA"], hidden: [] }).ok).toBe(true);
  });
});

describe("GET / PUT /api/rail-prefs guardRequest protection & 2-client sync", () => {
  test("enforces Host/Origin/CSRF guard, validates 400/413, enriches external agents, and syncs across 2 clients", async () => {
    const dir = tempDir();
    const prefsPath = join(dir, "rail-prefs.json");
    const app = createApp({
      providers: "inbox",
      liveEnabled: true,
      demoMode: false,
      demoShareEnabled: false,
      inboxStorePath: null,
      historyStorePath: null,
      railPrefsPath: prefsPath,
      inboxToken: "test-token-0123456789abcdef0123456789",
      lexiconPath: null,
      allowedHosts: ["127.0.0.1"],
      botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
      log: () => {},
    });

    // Seed two past external agents in history with timestamps (Cursor earlier than Claude Code)
    app.history.add({
      source: "inbox",
      agent: "Claude Code",
      cardId: "inbox:c1",
      itemNumber: 2,
      title: "Later contact",
      kind: "decide",
      summary: "OK",
      answeredAt: 2000,
    });
    app.history.add({
      source: "inbox",
      agent: "Cursor",
      cardId: "inbox:c2",
      itemNumber: 1,
      title: "Earlier contact",
      kind: "decide",
      summary: "OK",
      answeredAt: 1000,
    });

    const baseHeaders = { Host: "127.0.0.1:4177" };
    const authHeaders = {
      Host: "127.0.0.1:4177",
      Origin: "http://127.0.0.1:4177",
      "Content-Type": "application/json",
      "X-SwipeDeck-Token": app.token,
    };

    // 1. Bad Host rejected with 403
    const badHost = await app.fetch(new Request("http://evil.example/api/rail-prefs", { headers: { Host: "evil.example" } }));
    expect(badHost.status).toBe(403);

    // 2. Bad Origin rejected with 403
    const badOrigin = await app.fetch(
      new Request("http://127.0.0.1:4177/api/rail-prefs", {
        method: "PUT",
        headers: { ...authHeaders, Origin: "https://evil.example" },
        body: JSON.stringify({ order: [], hidden: [] }),
      }),
    );
    expect(badOrigin.status).toBe(403);

    // 3. Missing CSRF token rejected with 403
    const noCsrf = await app.fetch(
      new Request("http://127.0.0.1:4177/api/rail-prefs", {
        method: "PUT",
        headers: { Host: "127.0.0.1:4177", Origin: "http://127.0.0.1:4177", "Content-Type": "application/json" },
        body: JSON.stringify({ order: [], hidden: [] }),
      }),
    );
    expect(noCsrf.status).toBe(403);

    // 4. Invalid body -> 400
    const badBody = await app.fetch(
      new Request("http://127.0.0.1:4177/api/rail-prefs", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({ order: "invalid", hidden: [] }),
      }),
    );
    expect(badBody.status).toBe(400);

    // 5. Oversized payload -> 413
    const hugeBody = await app.fetch(
      new Request("http://127.0.0.1:4177/api/rail-prefs", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({ order: [], hidden: [], pad: "a".repeat(RAIL_PREFS_MAX_BYTES + 128) }),
      }),
    );
    expect(hugeBody.status).toBe(413);

    // 6. Client 1 (PC) updates order & hidden -> persisted on disk
    const putRes = await app.fetch(
      new Request("http://127.0.0.1:4177/api/rail-prefs", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({ v: 1, order: ["Claude Code", "Cursor"], hidden: ["Cursor"], unknownField: "drop" }),
      }),
    );
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { ok: boolean; prefs: { order: string[]; hidden: string[] } };
    expect(putJson.ok).toBe(true);
    expect(putJson.prefs.order).toEqual(["Claude Code", "Cursor"]);
    expect(putJson.prefs.hidden).toEqual(["Cursor"]);
    expect(statSync(prefsPath).mode & 0o777).toBe(0o600);

    // 7. Client 2 (Phone) fetches /api/rail-prefs and /api/queue -> sees synced prefs + first-contact external bots with official brand logos
    const getRes = await app.fetch(new Request("http://127.0.0.1:4177/api/rail-prefs", { headers: baseHeaders }));
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as { ok: boolean; prefs: { order: string[]; hidden: string[] } };
    expect(getJson.prefs.order).toEqual(["Claude Code", "Cursor"]);
    expect(getJson.prefs.hidden).toEqual(["Cursor"]);

    const qRes = await app.fetch(new Request("http://127.0.0.1:4177/api/queue?mode=live", { headers: baseHeaders }));
    expect(qRes.status).toBe(200);
    const qJson = (await qRes.json()) as { bots: BotStatus[]; railPrefs: { order: string[]; hidden: string[] } };
    // Server returns default order (Cursor earliest @1000, then Claude Code @2000) with official agent logos & offline: true
    expect(qJson.bots.map((b) => [b.name, b.origin, b.offline, b.avatarKind])).toEqual([
      ["Cursor", "external", true, "agent"],
      ["Claude Code", "external", true, "agent"],
    ]);
    expect(qJson.railPrefs.order).toEqual(["Claude Code", "Cursor"]);
    expect(qJson.railPrefs.hidden).toEqual(["Cursor"]);

    app.inbox?.dispose();
  });
});
