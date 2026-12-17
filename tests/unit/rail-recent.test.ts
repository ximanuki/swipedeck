// Bot rail newest-message order: which time counts, how bots without a message keep their place,
// and how the order the owner is looking at is held while the rail is touched.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  chatUnreadSignature,
  computeAgentLastAt,
  computeChatUnread,
  type ChatUnreadRow,
} from "../../src/shared/chat-unread";
import { keepShownOrder, lastAtByKey, orderByNewestMessage, sameOrder } from "../../src/shared/rail-recent";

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
  const css = readFileSync(resolve(import.meta.dir, "../../src/client/styles/68-rail-recent.css"), "utf8");

  test("the rail is built without HTML strings", () => {
    expect(rail).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });

  test("moves skip animation when motion is reduced, and taps never flash a platform highlight", () => {
    expect(rail).toMatch(/function slideMoved[\s\S]*?if \(reduced\(\)\) return;/);
    expect(css).toMatch(/\.ledbar \.led \{[^}]*-webkit-tap-highlight-color: transparent;/);
  });
});
