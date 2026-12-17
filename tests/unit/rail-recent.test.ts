// Bot rail newest-message order: which time counts, how bots without a message keep their place,
// and how the order the owner is looking at is held while the rail is touched.
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createApp } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";
import type { RunResult } from "../../src/server/orca-adapter";
import type { AgentThread } from "../../src/shared/agent-chat";
import { resolveRailEntries } from "../../src/shared/rail-prefs";
import type { BotStatus } from "../../src/shared/types";
import {
  chatUnreadSignature,
  computeAgentLastAt,
  computeChatUnread,
  type ChatUnreadRow,
} from "../../src/shared/chat-unread";
import { keepShownOrder, lastAtByKey, orderByNewestMessage, orderPinnedFirst, sameOrder } from "../../src/shared/rail-recent";

const KEY_A = "a".repeat(32);
const KEY_B = "b".repeat(32);
const KEY_C = "c".repeat(32);
const KEY_PC = "d".repeat(32);

let seq = 0;
function row(agent: string, channel: string, role: "owner" | "agent", at: number, extra: Partial<ChatUnreadRow> = {}): ChatUnreadRow {
  seq += 1;
  return { id: `req-${seq}`, agent, channel, title: "Home", role, at, status: role === "owner" ? "accepted" : "received", ...extra };
}

describe("computeAgentLastAt", () => {
  test("takes the bot's newest reply, or the owner's own newer send, read or not", () => {
    const rows = [
      row("Kiwi", KEY_A, "owner", 1000),
      row("Kiwi", KEY_A, "agent", 2000),
      row("Mint", KEY_B, "owner", 1500),
      row("Mint", KEY_B, "agent", 1600),
      row("Mint", KEY_B, "owner", 3000),
    ];
    expect(computeAgentLastAt(rows)).toEqual({ Kiwi: 2000, Mint: 3000 });
    // Reading every channel changes unread, never the newest-message time.
    const read = computeChatUnread(rows, { [KEY_A]: 9999, [KEY_B]: 9999 });
    expect(read.totalUnread).toBe(0);
    expect(read.lastAtByAgent).toEqual({ Kiwi: 2000, Mint: 3000 });
  });

  test("a reply dated back counts from when it reached the owner", () => {
    const rows = [row("Kiwi", KEY_A, "owner", 1000), row("Kiwi", KEY_A, "agent", 1100, { placedAt: 5000 })];
    expect(computeAgentLastAt(rows)).toEqual({ Kiwi: 5000 });
  });

  test("a thread the owner never spoke in from SWIPEDECK never moves its bot", () => {
    const rows = [row("Kiwi", KEY_A, "owner", 1000), row("Kiwi", KEY_A, "agent", 1200), row("Kiwi", KEY_PC, "agent", 9000), row("Plum", KEY_C, "agent", 9500)];
    expect(computeAgentLastAt(rows)).toEqual({ Kiwi: 1200 });
  });

  test("the signature changes when only the newest-message time moves, so open pages redraw", () => {
    const before = computeChatUnread([row("Kiwi", KEY_A, "owner", 1000)], {});
    const after = computeChatUnread([row("Kiwi", KEY_A, "owner", 1000), row("Kiwi", KEY_A, "owner", 2000)], {});
    expect(before.totalUnread).toBe(0);
    expect(after.totalUnread).toBe(0);
    expect(chatUnreadSignature(after)).not.toBe(chatUnreadSignature(before));
  });

  test("an agent name never reaches the object's prototype", () => {
    const out = computeAgentLastAt([row("__proto__", KEY_A, "owner", 1000), row("constructor", KEY_B, "owner", 2000)]);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.keys(out).sort()).toEqual(["__proto__", "constructor"]);
  });
});

describe("orderByNewestMessage", () => {
  const saved = ["Atlas", "Bramble", "Cedar", "Dune", "Ember"];

  test("bots with a message come first, newest first; the rest keep the saved order below", () => {
    const out = orderByNewestMessage(saved, (n) => n, { Dune: 300, bramble: 900, Ember: 500 });
    expect(out).toEqual(["Bramble", "Ember", "Dune", "Atlas", "Cedar"]);
  });

  test("no message anywhere keeps the saved order exactly", () => {
    expect(orderByNewestMessage(saved, (n) => n, undefined)).toEqual(saved);
    expect(orderByNewestMessage(saved, (n) => n, {})).toEqual(saved);
  });

  test("equal times keep the saved order; bad times count as no message", () => {
    const out = orderByNewestMessage(saved, (n) => n, { Cedar: 700, Atlas: 700, Bramble: Number.NaN, Dune: -5 });
    expect(out).toEqual(["Atlas", "Cedar", "Bramble", "Dune", "Ember"]);
  });

  test("names that differ only in case or spaces share the newest time", () => {
    expect(lastAtByKey({ " Kiwi ": 100, kiwi: 400, KIWI: 200 }).get("kiwi")).toBe(400);
  });
});

describe("newest message with the saved Settings order and hidden bots", () => {
  const bot = (name: string): BotStatus => ({ id: name.toLowerCase(), name, paused: false, chats: 0, needsYou: 0, inProgress: 0, led: "idle", origin: "orca" });
  const bots = ["Atlas", "Bramble", "Cedar", "Dune", "Ember"].map(bot);

  test("the saved order places bots without a message; hidden bots stay out unless they have asks", () => {
    const prefs = { order: ["Ember", "Cedar", "Atlas", "Dune", "Bramble"], hidden: ["Dune", "Bramble"] };
    const visible = resolveRailEntries(bots, { Bramble: 1 }, prefs).visible;
    // Dune is hidden and has no ask: a message never brings it back. Bramble shows while it has an ask.
    expect(visible.map((e) => e.bot.name)).toEqual(["Ember", "Cedar", "Atlas", "Bramble"]);
    const ordered = orderByNewestMessage(visible, (e) => e.bot.name, { Atlas: 500, Dune: 900, Bramble: 300 });
    expect(ordered.map((e) => e.bot.name)).toEqual(["Atlas", "Bramble", "Ember", "Cedar"]);
  });

  test("orderPinnedFirst keeps pinned bots at the front in pin order regardless of newest messages", () => {
    const prefs = {
      order: ["Atlas", "Bramble", "Cedar", "Dune", "Ember"],
      hidden: ["Dune"],
      pinned: ["Ember", "  bramble ", "Dune", "UnknownBot", "EMBER"],
    };
    const visible = resolveRailEntries(bots, { Cedar: 1 }, prefs).visible;
    // Dune is hidden with 0 asks so it is absent from visible rail even though pinned.
    const recent = orderByNewestMessage(visible, (e) => e.bot.name, { Atlas: 900, Bramble: 800, Cedar: 700, Ember: 100 });
    const ordered = orderPinnedFirst(recent, (e) => e.bot.name, prefs.pinned);
    // Pinned bots stay in exact pin order (Ember, Bramble) even though Bramble & Atlas have newer messages.
    expect(ordered.map((e) => e.bot.name)).toEqual(["Ember", "Bramble", "Atlas", "Cedar"]);
    expect(ordered.slice(0, 2).every((e) => e.pinned)).toBe(true);
    expect(ordered.slice(2).every((e) => !e.pinned)).toBe(true);
  });
});

describe("keepShownOrder", () => {
  test("keeps what is drawn, adds new bots at the end, drops gone ones", () => {
    const desired = ["Ember", "Atlas", "Fern", "Cedar"];
    expect(keepShownOrder(desired, (n) => n, ["Atlas", "Bramble", "cedar", "Ember"])).toEqual(["Atlas", "Cedar", "Ember", "Fern"]);
  });

  test("sameOrder ignores case and outer spaces", () => {
    expect(sameOrder(["Atlas", "Cedar"], [" atlas", "CEDAR "])).toBe(true);
    expect(sameOrder(["Atlas", "Cedar"], ["Cedar", "Atlas"])).toBe(false);
    expect(sameOrder(["Atlas"], ["Atlas", "Cedar"])).toBe(false);
  });
});

describe("rail source guards", () => {
  const rail = readFileSync(resolve(import.meta.dir, "../../src/client/rail.ts"), "utf8");
  const railPins = readFileSync(resolve(import.meta.dir, "../../src/client/rail-pins.ts"), "utf8");
  const css = readFileSync(resolve(import.meta.dir, "../../src/client/styles/68-rail-recent.css"), "utf8");
  const pinCss = readFileSync(resolve(import.meta.dir, "../../src/client/styles/71-rail-pins.css"), "utf8");

  test("the rail and pin menu are built without HTML strings", () => {
    expect(rail).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    expect(railPins).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });

  test("long-press uses 500ms / 10px thresholds and suppresses tap highlight & callout", () => {
    expect(railPins).toMatch(/RAIL_LONG_PRESS_MS\s*=\s*500/);
    expect(railPins).toMatch(/RAIL_LONG_PRESS_SLOP_PX\s*=\s*10/);
    expect(pinCss).toContain("-webkit-tap-highlight-color: transparent;");
    expect(pinCss).toContain("-webkit-touch-callout: none;");
  });

  test("moves skip animation when motion is reduced, and taps never flash a platform highlight", () => {
    expect(rail).toMatch(/function slideMoved[\s\S]*?if \(reduced\(\)\) return;/);
    expect(css).toMatch(/\.ledbar \.led \{[^}]*-webkit-tap-highlight-color: transparent;/);
  });
});

describe("owner sends tell every open page", () => {
  test("a send that ends unconfirmed (504 send_unknown) still announces the changed order", async () => {
    let sendMode: "ok" | "timeout" = "ok";
    const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    const app = createApp({
      liveEnabled: true, demoMode: false, demoShareEnabled: false, providers: "orca", publicUrl: null,
      allowedHosts: ["127.0.0.1"], lexiconPath: null, historyStorePath: null, inboxStorePath: null,
      botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }), mediaPolicy: { roots: [], denied: [] },
      runner: async (args) => {
        const cmd = args.slice(0, 2).join(" ");
        if (cmd === "bot list") return ok({ bots: [{ id: "k1", name: "Kiwi", paused: false }] });
        if (cmd === "bot chats") return ok({ bot: "Kiwi", chats: [{ id: "k-home", title: "Home", home: true }] });
        if (cmd === "bot item") return ok(args[2] === "list" ? { items: [], counts: {} } : { item: null, events: [] });
        if (cmd === "agent read") return ok({ orcaSessionId: args[2], kind: "chat", state: "done", entries: [] });
        if (cmd === "agent send") {
          if (sendMode === "timeout") return { code: 1, timedOut: true, stdout: "", stderr: "" };
          return ok({ status: "accepted", receipt: { requestId: randomUUID() } });
        }
        throw new Error("unexpected: " + args.join(" "));
      },
    });
    const published: string[] = [];
    const publish = app.events.publish.bind(app.events);
    app.events.publish = (e) => {
      if (e.type === "chat_unread_changed") published.push(String(e.reason));
      publish(e);
    };
    const post = async (path: string, body: unknown) => {
      const res = await app.fetch(new Request("http://127.0.0.1" + path, {
        method: "POST",
        headers: { host: "127.0.0.1", origin: "http://127.0.0.1", "content-type": "application/json", "x-swipedeck-token": app.token },
        body: JSON.stringify(body),
      }));
      return { status: res.status, data: (await res.json()) as any };
    };
    const thread = (await post("/api/agent/thread", { agent: "Kiwi" })).data as AgentThread;
    const channel = thread.selected!;

    const sent = await post("/api/agent/message", { agent: "Kiwi", channel, text: "棚の札は？", requestId: randomUUID(), confirmSend: true });
    expect(sent.status).toBe(200);
    expect(published).toEqual(["send"]);
    const firstAt = app.chatUnread.summary().lastAtByAgent?.Kiwi ?? 0;
    expect(firstAt).toBeGreaterThan(0);

    await Bun.sleep(5);
    sendMode = "timeout";
    const unknown = await post("/api/agent/message", { agent: "Kiwi", channel, text: "写真は？", requestId: randomUUID(), confirmSend: true });
    expect(unknown.status).toBe(504);
    expect(unknown.data.code).toBe("send_unknown");
    expect(app.chatUnread.summary().lastAtByAgent?.Kiwi ?? 0).toBeGreaterThan(firstAt);
    expect(published).toEqual(["send", "send"]);
    app.events.closeAll();
  });
});
