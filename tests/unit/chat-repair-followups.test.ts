// Item #406 follow-ups after PR #11.
// - Backups named by the millisecond collided (EEXIST) when two were made in the same millisecond, in
//   CI and possibly at start-up.
// - Re-audit R2: the CLI missed a server slow to answer or listening on SWIPEDECK_HOST (P2-1); a reply
//   dated back had no mark on screen (P2-4); `clean` stopped on a directory with a matching name (nit).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installMiniDom, type InstalledDom } from "./helpers/mini-dom";
import "../../src/server";
import { ChatLog, messageView, type ChatRow } from "../../src/server/chat-log";
import { backUpLedger, removeRepairFiles, repairFiles, undoneRepairs, undoReplyTimeRepair } from "../../src/server/chat-reply-repair";
import { portInUse, runChatRepair, serverAddresses } from "../../src/cli/chat-repair";

function ledgerFile(rows: ChatRow[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "swipedeck-repair-followups-"));
  const path = join(dir, "history.json.messages");
  writeFileSync(path, JSON.stringify({ v: 1, rows }) + "\n", { mode: 0o600 });
  return path;
}

describe("backups made in the same millisecond", () => {
  test("each gets its own name; none fails with EEXIST", () => {
    const path = ledgerFile();
    const names = [0, 1, 2].map(() => backUpLedger(path, () => 0));
    expect(new Set(names).size).toBe(3);
    expect(repairFiles(path).backups.length).toBe(3);
    // The copies sort in the order they were made (`clean --keep` keeps the newest).
    expect(repairFiles(path).backups).toEqual(names);
    expect(new ChatLog(path).all()).toEqual([]);
  });

  test("many at once (as a busy start-up or CI would) all succeed", () => {
    const path = ledgerFile();
    const names = Array.from({ length: 50 }, () => backUpLedger(path));
    expect(new Set(names).size).toBe(50);
    for (const n of names) expect(readFileSync(n, "utf8")).toBe(readFileSync(path, "utf8"));
  });
});

describe("clean leaves anything but plain files alone (R2 nit)", () => {
  test("a directory with a matching name is neither listed nor removed", () => {
    const path = ledgerFile();
    const backup = backUpLedger(path);
    mkdirSync(`${path}.bak-directory`);
    expect(repairFiles(path).backups).toEqual([backup]);
    expect(removeRepairFiles(path)).toEqual([backup]);
    expect(existsSync(`${path}.bak-directory`)).toBe(true);
  });
});

describe("the list of undone repairs", () => {
  test("undo stops with a clear message, and changes nothing, when a directory has the list's name (PR #14 nit-1)", async () => {
    const owner: ChatRow = {
      id: "0".repeat(32), role: "owner", agent: "Studio", channel: "c".repeat(32), title: "Home", source: "orca", text: "x", at: 1_000, status: "received",
    };
    const path = ledgerFile([owner]);
    const original = readFileSync(path, "utf8");
    mkdirSync(`${path}.repair-undone.json`);
    const record = `${path}.reply-times-x.json`;
    writeFileSync(record, JSON.stringify({ v: 1, reason: "test", backup: null, fixes: [{ id: owner.id, before: 500, after: 1_000 }] }));
    const lines: string[] = [];
    const code = await runChatRepair(["undo", record], { ledger: path }, { out: (l) => lines.push(l), serverRunning: async () => false });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("is not a plain file");
    expect(readFileSync(path, "utf8")).toBe(original);
    expect(repairFiles(path).backups).toEqual([]);
    expect(() => undoReplyTimeRepair(new ChatLog(path), { fixes: [{ id: owner.id, before: 500, after: 1_000 }] }, path)).toThrow("is not a plain file");
    expect(readFileSync(path, "utf8")).toBe(original);
  });

  test("a missing, unreadable or malformed file holds nothing back", () => {
    const path = ledgerFile();
    expect(undoneRepairs(path).size).toBe(0);
    expect(undoneRepairs(null).size).toBe(0);
    writeFileSync(`${path}.repair-undone.json`, "{not json");
    expect(undoneRepairs(path).size).toBe(0);
    writeFileSync(`${path}.repair-undone.json`, JSON.stringify({ v: 2, ids: ["a"] }));
    expect(undoneRepairs(path).size).toBe(0);
    writeFileSync(`${path}.repair-undone.json`, JSON.stringify({ v: 1, ids: ["a", 3, null, "b"] }));
    expect([...undoneRepairs(path)]).toEqual(["a", "b"]);
  });
});

describe("chat-repair finds a running server (R2 P2-1)", () => {
  let slow: ReturnType<typeof Bun.serve>;
  let silent: Server;
  let silentPort = 0;
  beforeAll(async () => {
    // A server that answers only after 3 s (the audit's), and one that takes connections and never answers.
    slow = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async () => { await Bun.sleep(3_000); return new Response("ok"); } });
    silent = createServer(() => {});
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    silentPort = (silent.address() as { port: number }).port;
  });
  afterAll(() => { slow.stop(true); silent.close(); });

  async function freePort() {
    const s = createServer();
    await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
    const port = (s.address() as { port: number }).port;
    await new Promise<void>((resolve) => s.close(() => resolve()));
    return port;
  }

  test("a server slow to answer, or one that never answers, counts as running, without waiting for it", async () => {
    const started = Date.now();
    expect(await portInUse("127.0.0.1", slow.port!)).toBe(true);
    expect(await portInUse("127.0.0.1", silentPort)).toBe(true);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test("a port nobody listens on does not", async () => {
    expect(await portInUse("127.0.0.1", await freePort())).toBe(false);
  });

  test("it looks where `doctor` does: SWIPEDECK_HOST and SWIPEDECK_PORT, and 127.0.0.1", () => {
    expect(serverAddresses({})).toEqual([{ host: "127.0.0.1", port: 4177 }]);
    expect(serverAddresses({ SWIPEDECK_HOST: "100.64.0.7", SWIPEDECK_PORT: "5000" })).toEqual([
      { host: "100.64.0.7", port: 5000 }, { host: "127.0.0.1", port: 5000 },
    ]);
    expect(serverAddresses({ SWIPEDECK_HOST: "0.0.0.0" })).toEqual([{ host: "127.0.0.1", port: 4177 }]);
    expect(serverAddresses({ SWIPEDECK_HOST: "::" })).toEqual([{ host: "127.0.0.1", port: 4177 }]);
    expect(serverAddresses({ SWIPEDECK_HOST: "[::1]" })).toEqual([{ host: "::1", port: 4177 }, { host: "127.0.0.1", port: 4177 }]);
  });

  const owner: ChatRow = {
    id: "0".repeat(32), role: "owner", agent: "Studio", channel: "c".repeat(32), title: "Home", source: "orca", text: "こんにちは", at: 1_000, status: "received",
  };

  test("undo and merge-follow-ups refuse while the slow server runs, and leave the ledger alone", async () => {
    const path = ledgerFile([owner]);
    const original = readFileSync(path, "utf8");
    const record = `${path}.reply-times-x.json`;
    writeFileSync(record, JSON.stringify({ v: 1, reason: "test", backup: null, fixes: [] }));
    for (const args of [["merge-follow-ups"], ["undo", record]]) {
      const lines: string[] = [];
      const code = await runChatRepair(args, { ledger: path }, { out: (l) => lines.push(l), env: { SWIPEDECK_PORT: String(slow.port) } });
      expect(code).toBe(1);
      expect(lines.join("\n")).toContain("server seems to be running");
    }
    expect(readFileSync(path, "utf8")).toBe(original);
    expect(repairFiles(path).backups).toEqual([]);
  });

  test("with nothing on the port, they go ahead", async () => {
    const path = ledgerFile([owner]);
    const lines: string[] = [];
    const code = await runChatRepair(["merge-follow-ups"], { ledger: path }, { out: (l) => lines.push(l), env: { SWIPEDECK_PORT: String(await freePort()) } });
    expect(code).toBe(0);
    expect(lines).toEqual(["nothing to join"]);
  });
});

describe("a reply dated back says when it arrived (R2 P2-4)", () => {
  const base: ChatRow = {
    id: "r1", role: "agent", agent: "Studio", channel: "c", title: "Home", source: "orca", replyTo: "o1",
    text: "直せます。", at: 1_000, status: "received",
  };

  test("the server sends `arrivedAt` only for a bot reply placed later than its time", () => {
    expect(messageView({ ...base, placedAt: 90_000 }).arrivedAt).toBe(90_000);
    expect("arrivedAt" in messageView(base)).toBe(false);
    expect("arrivedAt" in messageView({ ...base, placedAt: 1_000 })).toBe(false);
    expect("arrivedAt" in messageView({ ...base, role: "owner", placedAt: 90_000 })).toBe(false);
  });

  let dom: InstalledDom;
  let bubble: typeof import("../../src/client/agent-dialog").bubble;
  beforeAll(async () => {
    dom = installMiniDom({ language: "ja-JP" });
    ({ bubble } = await import("../../src/client/agent-dialog"));
  });
  afterAll(() => dom.restore());

  const meta = (message: Parameters<typeof bubble>[0]) =>
    bubble(message, { onOpenMedia() {}, onOpenText() {} }).querySelector(".thread-meta")!;

  test("the bubble shows a small note with the time it arrived; other bubbles do not", () => {
    const today = new Date();
    const at = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 8, 2).getTime();
    const arrivedAt = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 10, 40).getTime();
    const late = meta({ id: "r1", role: "agent", text: "直せます。", at, status: "received", arrivedAt });
    const note = late.querySelector(".thread-late");
    expect(note).not.toBeNull();
    expect(note!.textContent).toBe("10:40 に届いた");
    // One run of text, spaced like "09:00 · 受け取り済み" (no flex gap between the time and the note).
    expect(late.children.length).toBe(1);
    expect(late.textContent).toBe("08:02 · 10:40 に届いた");
    expect(note!.getAttribute("title")).toContain("あとから届いた返事");
    expect(meta({ id: "r2", role: "agent", text: "x", at, status: "received" }).querySelector(".thread-late")).toBeNull();
    expect(meta({ id: "o1", role: "owner", text: "x", at, status: "received", arrivedAt }).querySelector(".thread-late")).toBeNull();
  });
});
