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
  RAIL_AVATAR_MAX_BYTES,
  RAIL_DISPLAY_NAME_MAX,
  RAIL_PREFS_MAX_BYTES,
  RAIL_PREFS_MAX_ITEMS,
  reorderRailAgent,
  reorderRailGroup,
  reorderRailSettingsList,
  resolveCustomAvatarUrl,
  resolveDisplayName,
  resolveRailEntries,
  sanitizeDisplayName,
  sanitizeRailPrefs,
  toggleRailAgentHidden,
  toggleRailAgentPinned,
  validateRailPrefsInput,
} from "../../src/shared/rail-prefs";
import type { BotStatus } from "../../src/shared/types";
import { BotAvatars } from "../../src/server/bot-avatars";
import { createApp } from "../../src/server/index";
import { detectAvatarImageType, RailPrefsStore } from "../../src/server/rail-prefs";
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
    state.setRailPrefs({ v: 1, order: ["Claude Code", "BotA", "BotB"], hidden: ["BotB"], pinned: [], updatedAt: 100 });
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
      pinned: [],
      iconOnly: false,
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
    expect(s5.get()).toEqual({ v: 1, order: ["BotA"], hidden: ["BotB"], pinned: [], iconOnly: false, updatedAt: 0 });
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
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.order).toEqual(["BotA", "Claude Code"]);
      expect(valid.hidden).toEqual(["BotA"]);
    }
    expect(sanitizeRailPrefs({ order: ["BotA"], hidden: [] }).ok).toBe(true);
  });

  test("overrides: displayName sanitization, backward-compatible load, and preservation across order/hidden reset", () => {
    const dir = tempDir();
    const file = join(dir, "rail-prefs.json");

    // 1. Legacy v1 file without `overrides` loads cleanly
    writeFileSync(file, JSON.stringify({ v: 1, order: ["BotA"], hidden: ["BotB"], updatedAt: 100 }), "utf8");
    chmodSync(file, 0o600);
    const store = new RailPrefsStore({ path: file, now: () => 200 });
    expect(store.get()).toEqual({ v: 1, order: ["BotA"], hidden: ["BotB"], pinned: [], iconOnly: false, updatedAt: 100 });

    // 2. Sanitize display names (control chars stripped, 40-char cap, XSS stays inert string)
    expect(sanitizeDisplayName("  My\u0007\nBot\tName  ")).toBe("My Bot Name");
    expect(sanitizeDisplayName("あ".repeat(60)).length).toBe(RAIL_DISPLAY_NAME_MAX);
    expect(sanitizeDisplayName("   ")).toBe("");
    const xss = '<img src=x onerror=alert(1)>';
    expect(sanitizeDisplayName(xss)).toBe(xss);

    // 3. Reject > 40 chars on strict PUT validation
    expect(validateRailPrefsInput({ order: [], hidden: [], overrides: { BotA: { displayName: "x".repeat(41) } } }).ok).toBe(false);
    expect(validateRailPrefsInput({ order: [], hidden: [], overrides: { BotA: { avatarId: "../evil.png" } } }).ok).toBe(false);

    // 4. Save displayName override, then reset order/hidden -> override MUST be preserved
    const saved = store.set({
      v: 1,
      order: ["BotB", "BotA"],
      hidden: ["BotB"],
      overrides: { "  BotA  ": { displayName: "Release Helper" } },
    });
    expect(resolveDisplayName("BotA", saved.overrides)).toBe("Release Helper");
    expect(resolveDisplayName("bota", saved.overrides)).toBe("Release Helper");

    const afterReset = store.reset();
    expect(afterReset.order).toEqual([]);
    expect(afterReset.hidden).toEqual([]);
    expect(resolveDisplayName("BotA", afterReset.overrides)).toBe("Release Helper");

    // Reload from disk verifies persistence & 0o600 mode
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const reloaded = new RailPrefsStore({ path: file });
    expect(resolveDisplayName("BotA", reloaded.get().overrides)).toBe("Release Helper");

    // Empty displayName clears override cleanly
    const cleared = reloaded.set({ v: 1, order: [], hidden: [], overrides: { BotA: { displayName: "   " } } });
    expect(cleared.overrides).toBeUndefined();
  });
});

describe("custom rail-avatar upload, magic-byte validation, serving security & orphan cleanup", () => {
  const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
  const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01]);
  const VALID_WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);

  test("detectAvatarImageType allows PNG/JPEG/WebP magic bytes only and rejects SVG/HTML/GIF/text", () => {
    expect(detectAvatarImageType(VALID_PNG)).toEqual({ ext: "png", mime: "image/png" });
    expect(detectAvatarImageType(VALID_JPEG)).toEqual({ ext: "jpg", mime: "image/jpeg" });
    expect(detectAvatarImageType(VALID_WEBP)).toEqual({ ext: "webp", mime: "image/webp" });
    expect(detectAvatarImageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(detectAvatarImageType(new TextEncoder().encode("<!DOCTYPE html><html><script>alert(1)</script></html>"))).toBeNull();
    expect(detectAvatarImageType(new TextEncoder().encode("GIF89a0123456789"))).toBeNull();
    expect(detectAvatarImageType(new TextEncoder().encode("plain text file content"))).toBeNull();
  });

  test("POST/GET/DELETE /api/rail-avatar enforces auth, magic bytes, 2 MiB limit, traversal guard, headers, and orphan cleanup", async () => {
    const dir = tempDir();
    const prefsPath = join(dir, "rail-prefs.json");
    const avatarsDir = join(dir, "rail-avatars");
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

    const authHeaders = {
      Host: "127.0.0.1:4177",
      Origin: "http://127.0.0.1:4177",
      "X-SwipeDeck-Token": app.token,
    };

    const upload = (agent: string, bytes: Uint8Array, filename: string, mime: string, headers: Record<string, string> = authHeaders) => {
      const form = new FormData();
      form.set("agent", agent);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      form.set("file", new File([copy.buffer], filename, { type: mime }));
      return app.fetch(new Request("http://127.0.0.1:4177/api/rail-avatar", { method: "POST", headers, body: form }));
    };

    // 1. Origin mismatch -> 403
    expect((await upload("Claude Code", VALID_PNG, "a.png", "image/png", { ...authHeaders, Origin: "https://evil.example" })).status).toBe(403);
    // 2. Missing CSRF token -> 403
    expect((await upload("Claude Code", VALID_PNG, "a.png", "image/png", { Host: "127.0.0.1:4177", Origin: "http://127.0.0.1:4177" })).status).toBe(403);

    // 3. Reject SVG, HTML, GIF, and spoofed .png with SVG bytes (415)
    expect((await upload("Claude Code", new TextEncoder().encode("<svg></svg>"), "a.svg", "image/svg+xml")).status).toBe(415);
    expect((await upload("Claude Code", new TextEncoder().encode("<svg onload=alert(1)></svg>"), "spoof.png", "image/png")).status).toBe(415);
    expect((await upload("Claude Code", new TextEncoder().encode("<!DOCTYPE html><body>x</body>"), "spoof.jpg", "image/jpeg")).status).toBe(415);
    expect((await upload("Claude Code", new TextEncoder().encode("GIF89a1234567890"), "anim.gif", "image/gif")).status).toBe(415);

    // 4. Reject > 2 MiB file (413)
    const oversized = new Uint8Array(RAIL_AVATAR_MAX_BYTES + 16);
    oversized.set(VALID_PNG, 0);
    expect((await upload("Claude Code", oversized, "huge.png", "image/png")).status).toBe(413);

    // 5. Valid PNG upload -> 200, 0o600 file in 0o700 dir, served with nosniff + sandbox CSP + image/png
    const upPng = await upload("Claude Code", VALID_PNG, "icon.png", "image/png");
    expect(upPng.status).toBe(200);
    const pngJson = (await upPng.json()) as { ok: true; avatarId: string; avatarUrl: string; prefs: { overrides?: Record<string, { avatarId?: string }> } };
    expect(pngJson.avatarId).toMatch(/^[a-f0-9]{24}\.png$/);
    expect(resolveCustomAvatarUrl("Claude Code", pngJson.prefs.overrides)).toBe(`/api/rail-avatar/${pngJson.avatarId}`);
    expect(statSync(join(avatarsDir, pngJson.avatarId)).mode & 0o777).toBe(0o600);

    const getPng = await app.fetch(new Request(`http://127.0.0.1:4177/api/rail-avatar/${pngJson.avatarId}`, { headers: { Host: "127.0.0.1:4177" } }));
    expect(getPng.status).toBe(200);
    expect(getPng.headers.get("content-type")).toBe("image/png");
    expect(getPng.headers.get("x-content-type-options")).toBe("nosniff");
    expect(getPng.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(new Uint8Array(await getPng.arrayBuffer())).toEqual(VALID_PNG);

    // 6. Path traversal & invalid ids blocked with 400
    for (const badId of ["..%2frail-prefs.json", "foo.svg", "short.png", "zzzzzzzzzzzzzzzzzzzzzzzz.png"]) {
      const r = await app.fetch(new Request(`http://127.0.0.1:4177/api/rail-avatar/${badId}`, { headers: { Host: "127.0.0.1:4177" } }));
      expect(r.status).toBe(400);
    }

    // 7. Replace with WebP -> old PNG file is automatically deleted (orphan cleanup)
    const upWebp = await upload("Claude Code", VALID_WEBP, "photo.webp", "image/webp");
    expect(upWebp.status).toBe(200);
    const webpJson = (await upWebp.json()) as { avatarId: string };
    expect(webpJson.avatarId).toMatch(/^[a-f0-9]{24}\.webp$/);
    expect(existsSync(join(avatarsDir, pngJson.avatarId))).toBe(false);
    expect(existsSync(join(avatarsDir, webpJson.avatarId))).toBe(true);

    // 8. Replace with JPEG -> old WebP deleted, JPEG served as image/jpeg
    const upJpg = await upload("Claude Code", VALID_JPEG, "cam.jpg", "image/jpeg");
    expect(upJpg.status).toBe(200);
    const jpgJson = (await upJpg.json()) as { avatarId: string };
    expect(jpgJson.avatarId).toMatch(/^[a-f0-9]{24}\.jpg$/);
    expect(existsSync(join(avatarsDir, webpJson.avatarId))).toBe(false);
    const getJpg = await app.fetch(new Request(`http://127.0.0.1:4177/api/rail-avatar/${jpgJson.avatarId}`, { headers: { Host: "127.0.0.1:4177" } }));
    expect(getJpg.headers.get("content-type")).toBe("image/jpeg");

    // 9. Delete avatar cleans up file while preserving displayName
    await app.fetch(
      new Request("http://127.0.0.1:4177/api/rail-prefs", {
        method: "PUT",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ order: [], hidden: [], overrides: { "Claude Code": { displayName: "Code Helper" } } }),
      }),
    );
    const delRes = await app.fetch(
      new Request("http://127.0.0.1:4177/api/rail-avatar/delete", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ agent: "Claude Code" }),
      }),
    );
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as { prefs: { overrides?: Record<string, { displayName?: string; avatarId?: string }> } };
    expect(existsSync(join(avatarsDir, jpgJson.avatarId))).toBe(false);
    expect(resolveDisplayName("Claude Code", delJson.prefs.overrides)).toBe("Code Helper");
    expect(resolveCustomAvatarUrl("Claude Code", delJson.prefs.overrides)).toBeNull();

    app.inbox?.dispose();
  });

  test("demo mode isolates rail-prefs & avatar uploads strictly in memory (zero disk writes)", async () => {
    const demoApp = createApp({
      demoMode: true,
      liveEnabled: true,
      demoShareEnabled: false,
      lexiconPath: null,
      allowedHosts: ["127.0.0.1"],
      botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
      log: () => {},
    });
    expect(demoApp.railPrefs.path).toBeNull();
    expect(demoApp.railPrefs.avatarsDir).toBeNull();
    const { avatarId } = demoApp.railPrefs.setAvatar("BotA", VALID_PNG);
    expect(demoApp.railPrefs.readAvatar(avatarId)?.mime).toBe("image/png");
    demoApp.railPrefs.deleteAvatar("BotA");
    expect(demoApp.railPrefs.readAvatar(avatarId)).toBeNull();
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

  test("pinned: backward-compatible load, blank/duplicate normalization, max count validation, atomic persistence, and API sync", async () => {
    const dir = tempDir();
    const prefsPath = join(dir, "rail-prefs.json");

    // 1. Legacy v1 file without `pinned` loads cleanly with `pinned: []`.
    writeFileSync(prefsPath, JSON.stringify({ v: 1, order: ["BotA", "BotB"], hidden: ["BotC"], updatedAt: 100 }), "utf8");
    chmodSync(prefsPath, 0o600);
    const store = new RailPrefsStore({ path: prefsPath, now: () => 500 });
    expect(store.get()).toEqual({ v: 1, order: ["BotA", "BotB"], hidden: ["BotC"], pinned: [], iconOnly: false, updatedAt: 100 });

    // 2. Strict PUT validation: strips blank entries, deduplicates case-insensitively keeping pin order,
    //    and rejects non-arrays, non-strings, invalid names, and > RAIL_PREFS_MAX_ITEMS.
    const valid = validateRailPrefsInput({
      v: 1,
      order: ["BotA"],
      hidden: [],
      pinned: ["  BotB  ", "", "   ", "BotA", "botb", "Claude Code"],
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.pinned).toEqual(["BotB", "BotA", "Claude Code"]);
    }
    expect(validateRailPrefsInput({ order: [], hidden: [], pinned: "BotA" }).ok).toBe(false);
    expect(validateRailPrefsInput({ order: [], hidden: [], pinned: [42] }).ok).toBe(false);
    expect(validateRailPrefsInput({ order: [], hidden: [], pinned: ["../evil"] }).ok).toBe(false);
    expect(
      validateRailPrefsInput({
        order: [],
        hidden: [],
        pinned: Array.from({ length: RAIL_PREFS_MAX_ITEMS + 1 }, (_, i) => `Bot${i}`),
      }).ok,
    ).toBe(false);

    // 3. Defensive disk sanitizer skips blank/invalid items, deduplicates, and caps at RAIL_PREFS_MAX_ITEMS.
    const sanitized = sanitizeRailPrefs({
      v: 1,
      order: [],
      hidden: [],
      pinned: ["", "  ", 99, "../evil", "Kumo", "kumo", ...Array.from({ length: RAIL_PREFS_MAX_ITEMS + 10 }, (_, i) => `Agent${i}`)],
    });
    expect(sanitized.ok).toBe(true);
    if (sanitized.ok) {
      expect(sanitized.prefs.pinned.length).toBe(RAIL_PREFS_MAX_ITEMS);
      expect(sanitized.prefs.pinned[0]).toBe("Kumo");
      expect(sanitized.prefs.pinned[1]).toBe("Agent0");
    }
    expect(sanitizeRailPrefs({ v: 1, order: [], hidden: [], pinned: "bad" }).ok).toBe(false);

    // 4. Atomic persistence (0o600), reload, omission preserves pinned, reset clears pinned while keeping overrides.
    const saved = store.set({
      v: 1,
      order: ["BotA", "BotB"],
      hidden: [],
      pinned: ["BotB", "  ", "BotA", "botb"],
      overrides: { BotA: { displayName: "Alpha" } },
    });
    expect(saved.pinned).toEqual(["BotB", "BotA"]);
    expect(statSync(prefsPath).mode & 0o777).toBe(0o600);

    // PUT omitting `pinned` keeps existing pinned list (legacy client compatibility).
    const kept = store.set({ v: 1, order: ["BotB", "BotA"], hidden: ["BotC"] });
    expect(kept.pinned).toEqual(["BotB", "BotA"]);

    // Reload from disk verifies persistence.
    const reloaded = new RailPrefsStore({ path: prefsPath });
    expect(reloaded.get().pinned).toEqual(["BotB", "BotA"]);

    // Avatar set/delete preserves pinned list.
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const afterAv = reloaded.setAvatar("BotA", pngBytes);
    expect(afterAv.prefs.pinned).toEqual(["BotB", "BotA"]);
    const afterDelAv = reloaded.deleteAvatar("BotA");
    expect(afterDelAv.pinned).toEqual(["BotB", "BotA"]);

    // reset() clears order, hidden, and pinned while preserving overrides.
    const afterReset = reloaded.reset();
    expect(afterReset.pinned).toEqual([]);
    expect(resolveDisplayName("BotA", afterReset.overrides)).toBe("Alpha");

    // 5. toggleRailAgentPinned helper & resolveRailEntries consistency with hidden + pending cards.
    expect(toggleRailAgentPinned([], "Kumo")).toEqual(["Kumo"]);
    expect(toggleRailAgentPinned(["Kumo", "Tsuki"], "  ")).toEqual(["Kumo", "Tsuki"]);
    expect(toggleRailAgentPinned(["Kumo", "Tsuki"], "Nami")).toEqual(["Kumo", "Tsuki", "Nami"]);
    expect(toggleRailAgentPinned(["Kumo", "Tsuki"], "kumo")).toEqual(["Tsuki"]);

    const resolved = resolveRailEntries(
      [mkOrcaBot("Hoshi"), mkOrcaBot("Kumo"), mkOrcaBot("Nami")],
      { Kumo: 2 },
      { order: [], hidden: ["Kumo", "Nami"], pinned: ["Kumo", "Nami"] },
    );
    // Kumo is hidden + pinned + pending(2) -> temporarily visible and marked pinned.
    // Nami is hidden + pinned + pending(0) -> stays hidden from visible rail, still marked pinned in Settings.
    expect(resolved.visible.map((e) => [e.bot.name, e.pinned, e.temporarilyVisible])).toEqual([
      ["Hoshi", false, false],
      ["Kumo", true, true],
    ]);
    expect(resolved.all.find((e) => e.bot.name === "Nami")).toMatchObject({ hidden: true, pinned: true, visibleInRail: false });

    // 6. Full HTTP API round-trip: PUT /api/rail-prefs with pinned -> GET /api/rail-prefs & /api/queue.
    const apiPrefsPath = join(dir, "api-rail-prefs.json");
    const app = createApp({
      liveEnabled: true,
      demoMode: false,
      demoShareEnabled: false,
      providers: "inbox",
      allowedHosts: ["127.0.0.1"],
      publicUrl: null,
      inboxStorePath: join(dir, "inbox.json"),
      historyStorePath: join(dir, "history.json"),
      lexiconPath: null,
      railPrefsPath: apiPrefsPath,
      botAvatars: new BotAvatars({ botsDir: join(dir, "no-bots"), assetsDir: join(dir, "no-assets") }),
      mediaPolicy: { roots: [dir], denied: [] },
    });
    const baseHeaders = { host: "127.0.0.1:4177" };
    const authHeaders = {
      ...baseHeaders,
      origin: "http://127.0.0.1:4177",
      "content-type": "application/json",
      "x-swipedeck-token": app.token,
    };
    const put = await app.fetch(
      new Request("http://127.0.0.1:4177/api/rail-prefs", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({ v: 1, order: ["Cursor", "Claude Code"], hidden: [], pinned: ["Claude Code", "", "claude code"] }),
      }),
    );
    expect(put.status).toBe(200);
    const putJson = (await put.json()) as { ok: boolean; prefs: { pinned: string[] } };
    expect(putJson.prefs.pinned).toEqual(["Claude Code"]);

    const badPin = await app.fetch(
      new Request("http://127.0.0.1:4177/api/rail-prefs", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({ v: 1, order: [], hidden: [], pinned: ["../bad"] }),
      }),
    );
    expect(badPin.status).toBe(400);

    const get = await app.fetch(new Request("http://127.0.0.1:4177/api/rail-prefs", { headers: baseHeaders }));
    expect(((await get.json()) as { prefs: { pinned: string[] } }).prefs.pinned).toEqual(["Claude Code"]);
    app.inbox?.dispose();
  });
});

describe("direct rail gestures", () => {
  const prefs = { pinned: ["C", "Hidden", "B"], order: ["A", "Hidden", "C", "B", "D"] };
  const shown = ["C", "B", "D", "E", "A"];
  test("moving pins preserves invisible pin slots and ordinary order", () => {
    expect(reorderRailGroup(prefs, shown, " b ", "C")).toEqual({ ...prefs, pinned: ["B", "Hidden", "C"] });
  });
  test("moving an ordinary bot saves displayed order, including new arrivals", () => {
    expect(reorderRailGroup(prefs, shown, "D", "A")).toEqual({ ...prefs, order: ["E", "Hidden", "C", "B", "A", "D"] });
    expect(reorderRailGroup({ ...prefs, order: [] }, shown, "A", "D")?.order).toEqual(["C", "B", "A", "D", "E"]);
  });
  test("ALL (null) as drag source never produces a write", () => {
    expect(reorderRailGroup(prefs, shown, null, "A")).toBeNull();
  });
  test("ALL (null) as drop target never produces a write", () => {
    expect(reorderRailGroup(prefs, shown, "A", null)).toBeNull();
  });
  test("cross-group drop from ordinary to pinned never produces a write", () => {
    expect(reorderRailGroup(prefs, shown, "A", "C")).toBeNull();
  });
  test("cross-group drop from pinned to ordinary never produces a write", () => {
    expect(reorderRailGroup(prefs, shown, "B", "A")).toBeNull();
  });
  test("hidden bot outside shown list never produces a write", () => {
    expect(reorderRailGroup(prefs, shown, "Hidden", "B")).toBeNull();
  });
  test("unchanged self-drop never produces a write", () => {
    expect(reorderRailGroup(prefs, shown, "C", "C")).toBeNull();
  });
  test("pin then unpin preserves the prior list and ordinary order", () => {
    const pinned = toggleRailAgentPinned(prefs.pinned, "D");
    expect(pinned).toEqual([...prefs.pinned, "D"]);
    expect(toggleRailAgentPinned(pinned, " d ")).toEqual(prefs.pinned);
    expect(prefs.order).toEqual(["A", "Hidden", "C", "B", "D"]);
  });
  test("P3-4: reorderRailGroup deduplicates duplicate pinned entries and ignores non-string/null items in shown", () => {
    const dupPinned = { pinned: ["x", "X", "y"], order: ["a", "b"] };
    const res = reorderRailGroup(dupPinned, ["x", "y", "a", "b"], "y", "x");
    expect(res).toEqual({ order: ["a", "b"], pinned: ["y", "x"] });
    expect(res!.pinned.every((v) => typeof v === "string")).toBe(true);

    const dirtyShown = [null, undefined, 42, "C", "B", "", "D", "E", "A"] as unknown as string[];
    expect(reorderRailGroup(prefs, dirtyShown, "B", "C")).toEqual({ ...prefs, pinned: ["B", "Hidden", "C"] });
    expect(reorderRailGroup(prefs, dirtyShown, "D", "A")).toEqual({ ...prefs, order: ["E", "Hidden", "C", "B", "A", "D"] });
    expect(reorderRailGroup(prefs, dirtyShown, "   ", "A")).toBeNull();
    expect(reorderRailGroup(prefs, dirtyShown, "A", "   ")).toBeNull();
  });
  test("L4 P2: reorderRailSettingsList syncs pinned and normal group edits without breaking boundaries", () => {
    const base = { pinned: ["C", "HiddenPin", "B"], order: [] as string[] };
    const displayed = ["C", "B", "A", "D", "E"];
    // Reorder within pinned group updates pinned (preserving HiddenPin slot) and keeps order untouched.
    expect(reorderRailSettingsList(base, displayed, 1, 0)).toEqual({
      order: [],
      pinned: ["B", "HiddenPin", "C"],
    });
    // Reorder within normal group updates order and keeps pinned untouched.
    expect(reorderRailSettingsList(base, displayed, 4, 2)).toEqual({
      order: ["C", "B", "E", "A", "D"],
      pinned: ["C", "HiddenPin", "B"],
    });
    // Adjacent boundary step (first normal up by 1 or last pinned down by 1) changes neither group -> null.
    expect(reorderRailSettingsList(base, displayed, 2, 1)).toBeNull();
    expect(reorderRailSettingsList(base, displayed, 1, 2)).toBeNull();
    // Dragging first pinned past second pinned into normal still reorders pinned cleanly.
    expect(reorderRailSettingsList(base, displayed, 0, 3)).toEqual({
      order: [],
      pinned: ["B", "HiddenPin", "C"],
    });
    // Without pins, behaves identically to plain list reorder.
    expect(reorderRailSettingsList({ pinned: [], order: [] }, ["A", "B", "C"], 2, 0)).toEqual({
      order: ["C", "A", "B"],
      pinned: [],
    });
  });

  test("iconOnly (#735): default false, strict boolean normalization, legacy file backward-compat, atomic 0o600 persistence, demo memory isolation, and reset", async () => {
    const dir = tempDir();
    const prefsPath = join(dir, "rail-prefs.json");

    // 1. Default is false.
    expect(defaultRailPrefs().iconOnly).toBe(false);

    // 2. Legacy v1 file lacking `iconOnly` loads cleanly as `iconOnly: false`.
    writeFileSync(
      prefsPath,
      JSON.stringify({ v: 1, order: ["BotA", "BotB"], hidden: ["BotC"], pinned: ["BotA"], updatedAt: 120 }),
      "utf8",
    );
    chmodSync(prefsPath, 0o600);
    const store = new RailPrefsStore({ path: prefsPath, now: () => 600 });
    expect(store.get()).toEqual({
      v: 1,
      order: ["BotA", "BotB"],
      hidden: ["BotC"],
      pinned: ["BotA"],
      iconOnly: false,
      updatedAt: 120,
    });

    // 3. Strict boolean validation on PUT and sanitizer.
    const vTrue = validateRailPrefsInput({ v: 1, order: [], hidden: [], iconOnly: true });
    expect(vTrue.ok).toBe(true);
    if (vTrue.ok) expect(vTrue.iconOnly).toBe(true);
    const vFalse = validateRailPrefsInput({ v: 1, order: [], hidden: [], iconOnly: false });
    expect(vFalse.ok).toBe(true);
    if (vFalse.ok) expect(vFalse.iconOnly).toBe(false);
    const vOmit = validateRailPrefsInput({ v: 1, order: [], hidden: [] });
    expect(vOmit.ok).toBe(true);
    if (vOmit.ok) expect(vOmit.iconOnly).toBeUndefined();

    for (const bad of ["true", "false", 1, 0, null, {}, []]) {
      expect(validateRailPrefsInput({ v: 1, order: [], hidden: [], iconOnly: bad }).ok).toBe(false);
      expect(sanitizeRailPrefs({ v: 1, order: [], hidden: [], iconOnly: bad }).ok).toBe(false);
    }
    const sanLegacy = sanitizeRailPrefs({ v: 1, order: ["BotA"], hidden: [] });
    expect(sanLegacy.ok).toBe(true);
    if (sanLegacy.ok) expect(sanLegacy.prefs.iconOnly).toBe(false);

    // 4. Atomic 0o600 persistence, legacy client omission preservation, avatar preservation, and reset -> false.
    const saved = store.set({
      v: 1,
      order: ["BotA"],
      hidden: [],
      pinned: ["BotA"],
      iconOnly: true,
      overrides: { BotA: { displayName: "Alpha" } },
    });
    expect(saved.iconOnly).toBe(true);
    expect(statSync(prefsPath).mode & 0o777).toBe(0o600);

    // Legacy client omitting `iconOnly` preserves existing `true`.
    const preserved = store.set({ v: 1, order: ["BotA", "BotB"], hidden: [] });
    expect(preserved.iconOnly).toBe(true);

    // Reload from disk preserves `iconOnly: true`.
    const reloaded = new RailPrefsStore({ path: prefsPath });
    expect(reloaded.get().iconOnly).toBe(true);

    // Avatar set/delete preserves `iconOnly: true`.
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    expect(reloaded.setAvatar("BotA", pngBytes).prefs.iconOnly).toBe(true);
    expect(reloaded.deleteAvatar("BotA").iconOnly).toBe(true);

    // reset() resets iconOnly back to false while preserving displayName overrides.
    const afterReset = reloaded.reset();
    expect(afterReset.iconOnly).toBe(false);
    expect(afterReset.order).toEqual([]);
    expect(afterReset.hidden).toEqual([]);
    expect(afterReset.pinned).toEqual([]);
    expect(resolveDisplayName("BotA", afterReset.overrides)).toBe("Alpha");
    expect(new RailPrefsStore({ path: prefsPath }).get().iconOnly).toBe(false);

    // 5. Full HTTP API round-trip (live atomic 0o600 + demoMode memory-only).
    const apiPrefsPath = join(dir, "api-icon-only.json");
    const app = createApp({
      liveEnabled: true,
      demoMode: false,
      demoShareEnabled: false,
      providers: "inbox",
      allowedHosts: ["127.0.0.1"],
      publicUrl: null,
      inboxStorePath: join(dir, "inbox.json"),
      historyStorePath: join(dir, "history.json"),
      lexiconPath: null,
      railPrefsPath: apiPrefsPath,
      botAvatars: new BotAvatars({ botsDir: join(dir, "no-bots"), assetsDir: join(dir, "no-assets") }),
      mediaPolicy: { roots: [dir], denied: [] },
    });
    const baseHeaders = { host: "127.0.0.1:4177" };
    const authHeaders = {
      ...baseHeaders,
      origin: "http://127.0.0.1:4177",
      "content-type": "application/json",
      "x-swipedeck-token": app.token,
    };

    const badReq = await app.fetch(
      new Request("http://127.0.0.1:4177/api/rail-prefs", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({ v: 1, order: [], hidden: [], iconOnly: "yes" }),
      }),
    );
    expect(badReq.status).toBe(400);

    const putOn = await app.fetch(
      new Request("http://127.0.0.1:4177/api/rail-prefs", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({ v: 1, order: [], hidden: [], pinned: [], iconOnly: true }),
      }),
    );
    expect(putOn.status).toBe(200);
    expect(((await putOn.json()) as { prefs: { iconOnly: boolean } }).prefs.iconOnly).toBe(true);
    expect(statSync(apiPrefsPath).mode & 0o777).toBe(0o600);

    const getRes = await app.fetch(new Request("http://127.0.0.1:4177/api/rail-prefs", { headers: baseHeaders }));
    expect(((await getRes.json()) as { prefs: { iconOnly: boolean } }).prefs.iconOnly).toBe(true);
    app.inbox?.dispose();

    // demoMode keeps iconOnly strictly in memory (zero disk writes).
    const demoApp = createApp({
      demoMode: true,
      liveEnabled: false,
      demoShareEnabled: false,
      lexiconPath: null,
      allowedHosts: ["127.0.0.1"],
      botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
      log: () => {},
    });
    expect(demoApp.railPrefs.path).toBeNull();
    const demoAuth = {
      host: "127.0.0.1:4177",
      origin: "http://127.0.0.1:4177",
      "content-type": "application/json",
      "x-swipedeck-token": demoApp.token,
    };
    const demoPut = await demoApp.fetch(
      new Request("http://127.0.0.1:4177/api/rail-prefs", {
        method: "PUT",
        headers: demoAuth,
        body: JSON.stringify({ v: 1, order: [], hidden: [], pinned: [], iconOnly: true }),
      }),
    );
    expect(demoPut.status).toBe(200);
    expect(demoApp.railPrefs.get().iconOnly).toBe(true);
  });
});
