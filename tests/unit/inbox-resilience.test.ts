// Wave 1: inbox store resilience (read-only fallback, rollback on failed writes), SWIPEDECK_INBOX_TOKEN
// validation, structured options (JA + EN), code blocks, expiresAt.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { askToCardParts, CODE_BLOCKS_MAX, extractCodeBlocks, parseLayers, parsePlainOption } from "../../src/server/ask";
import { BotAvatars } from "../../src/server/bot-avatars";
import { GenericInbox, INBOX_EXPIRY_MAX_MS, INBOX_EXPIRY_MIN_MS, normalizeAskInput } from "../../src/server/inbox";
import { createApp, type App } from "../../src/server/index";
import { DispatchError } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy, checkInboxTokenValue, resolveInboxToken } from "../../src/server/security";
import type { QueueResponse } from "../../src/shared/types";

type Json = Record<string, any>;
const ORIGIN = "http://127.0.0.1:4177";
const TOKEN = "resilience-test-token-".padEnd(48, "r");
let dir: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-res-")));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const register = () => null;

describe("inbox store resilience", () => {
  test("unreadable store that cannot be moved aside: read-only, writes refused (503), file untouched", () => {
    const sdir = join(dir, "ro");
    mkdirSync(sdir);
    const store = join(sdir, "inbox.json");
    writeFileSync(store, "{not json at all");
    chmodSync(sdir, 0o555); // the rename aside fails, reading still works
    const logs: string[] = [];
    try {
      const box = new GenericInbox({ storePath: store, register, log: (m) => logs.push(m) });
      expect(box.storeReadOnly).toBe(true);
      expect(logs.some((l) => l.includes("read-only"))).toBe(true);
      let err: unknown;
      try {
        box.create({ title: "書けない" });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(DispatchError);
      expect((err as DispatchError).code).toBe("store_readonly");
      expect((err as DispatchError).status).toBe(503);
      expect(box.pendingCount).toBe(0);
    } finally {
      chmodSync(sdir, 0o755);
    }
    expect(readFileSync(store, "utf8")).toBe("{not json at all");
  });

  test("unreadable store that can be moved aside: moved, inbox stays writable", () => {
    const sdir = join(dir, "aside");
    mkdirSync(sdir);
    const store = join(sdir, "inbox.json");
    writeFileSync(store, "garbage");
    const box = new GenericInbox({ storePath: store, register, now: () => 1234 });
    expect(box.storeReadOnly).toBe(false);
    expect(existsSync(`${store}.unreadable-1234`)).toBe(true);
    box.create({ title: "ok" });
    expect(box.pendingCount).toBe(1);
  });

  test("non-object JSON store roots (null and []) follow the same backup-aside and read-only fallback", () => {
    for (const [tag, payload] of [["null", "null\n"], ["array", "[]\n"]] as const) {
      const mdir = join(dir, `nonobj-move-${tag}`);
      mkdirSync(mdir);
      const mstore = join(mdir, "inbox.json");
      writeFileSync(mstore, payload);
      const moved = new GenericInbox({ storePath: mstore, register, now: () => 5678 });
      expect(moved.storeReadOnly).toBe(false);
      expect(existsSync(`${mstore}.unreadable-5678`)).toBe(true);
      moved.create({ title: `recovered-${tag}` });
      expect(moved.pendingCount).toBe(1);

      const rdir = join(dir, `nonobj-ro-${tag}`);
      mkdirSync(rdir);
      const rstore = join(rdir, "inbox.json");
      writeFileSync(rstore, payload);
      chmodSync(rdir, 0o555);
      try {
        const ro = new GenericInbox({ storePath: rstore, register });
        expect(ro.storeReadOnly).toBe(true);
        expect(() => ro.create({ title: "blocked" })).toThrow(DispatchError);
        expect(ro.pendingCount).toBe(0);
      } finally {
        chmodSync(rdir, 0o755);
      }
      expect(readFileSync(rstore, "utf8")).toBe(payload);
    }
  });

  test("a failed write rolls create / cancel back: memory, item numbers and waiters match the disk", async () => {
    const sdir = join(dir, "rollback");
    mkdirSync(sdir);
    const store = join(sdir, "inbox.json");
    const box = new GenericInbox({ storePath: store, register });
    const changes: string[] = [];
    box.onChange((e) => changes.push(e.type));
    const first = box.create({ title: "一つ目" }).ask;
    expect(first.itemNumber).toBe(1);
    const onDisk = readFileSync(store, "utf8");
    chmodSync(sdir, 0o555);
    try {
      expect(() => box.create({ title: "失敗する" })).toThrow(DispatchError);
      try {
        box.create({ title: "失敗する" });
      } catch (e) {
        expect((e as DispatchError).code).toBe("store_write_failed");
        expect((e as DispatchError).status).toBe(503);
      }
      expect(box.pendingCount).toBe(1);
      expect(box.list("all")).toHaveLength(1);
      // Settle rollback: the waiter is not woken, the ask stays pending.
      let woke = false;
      const waiting = box.waitForResolution(first.id, 50).then((r) => {
        woke = r?.status !== "pending";
      });
      expect(() => box.cancel(first.id)).toThrow(DispatchError);
      expect(box.get(first.id)!.status).toBe("pending");
      expect(box.get(first.id)!.resolution).toBeNull();
      expect(box.pendingCards()).toHaveLength(1);
      await waiting;
      expect(woke).toBe(false);
      expect(readFileSync(store, "utf8")).toBe(onDisk);
    } finally {
      chmodSync(sdir, 0o755);
    }
    expect(changes).toEqual(["ask_created"]);
    // Writable again: the next ask gets item number 2 (the failed ones did not consume numbers).
    expect(box.create({ title: "二つ目" }).ask.itemNumber).toBe(2);
    expect(box.cancel(first.id)!.status).toBe("cancelled");
    expect(changes).toEqual(["ask_created", "ask_created", "ask_resolved"]);
    const reloaded = new GenericInbox({ storePath: store, register });
    expect(reloaded.get(first.id)!.status).toBe("cancelled");
    expect(reloaded.pendingCount).toBe(1);
  });
});

describe("SWIPEDECK_INBOX_TOKEN validation", () => {
  const path = () => join(dir, "tok", "inbox-token");
  test("env and file tokens need 32+ chars and no whitespace / control characters; explicit option is caller-owned", () => {
    expect(checkInboxTokenValue("a".repeat(32))).toBeNull();
    expect(checkInboxTokenValue("a".repeat(31))).toContain("at least 32");
    expect(checkInboxTokenValue(`${"a".repeat(20)} ${"b".repeat(20)}`)).toContain("whitespace");
    expect(checkInboxTokenValue(`${"a".repeat(40)}\u0007`)).toContain("control");
    expect(checkInboxTokenValue(`${"a".repeat(40)}\u007f`)).toContain("control");
    const short = () => resolveInboxToken({ path: path() }, { SWIPEDECK_INBOX_TOKEN: "short" } as NodeJS.ProcessEnv);
    expect(short).toThrow("at least 32");
    let msg = "";
    try {
      short();
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).not.toContain("short"); // the message never echoes the token
    expect(() => resolveInboxToken({ path: path() }, { SWIPEDECK_INBOX_TOKEN: `${"x".repeat(20)}\t${"y".repeat(20)}` } as NodeJS.ProcessEnv)).toThrow("whitespace");
    expect(resolveInboxToken({ path: path() }, { SWIPEDECK_INBOX_TOKEN: `  ${"z".repeat(40)}  ` } as NodeJS.ProcessEnv)).toEqual({ token: "z".repeat(40), source: "env" });
    // Weak / malformed token files are rejected with the same strength checks (never echoing the secret).
    const fdir = join(dir, "tok-file-check");
    mkdirSync(fdir, { mode: 0o700 });
    const weakFile = join(fdir, "weak-token");
    writeFileSync(weakFile, "tiny-secret\n", { mode: 0o600 });
    let fileErr = "";
    try {
      resolveInboxToken({ path: weakFile }, {} as NodeJS.ProcessEnv);
    } catch (e) {
      fileErr = (e as Error).message;
    }
    expect(fileErr).toContain("inbox token file");
    expect(fileErr).toContain("at least 32");
    expect(fileErr).not.toContain("tiny-secret");
    const wsFile = join(fdir, "ws-token");
    writeFileSync(wsFile, `${"m".repeat(20)} ${"n".repeat(20)}\n`, { mode: 0o600 });
    expect(() => resolveInboxToken({ path: wsFile }, {} as NodeJS.ProcessEnv)).toThrow("whitespace");
    const okFile = join(fdir, "ok-token");
    writeFileSync(okFile, `${"k".repeat(43)}\n`, { mode: 0o600 });
    expect(resolveInboxToken({ path: okFile }, {} as NodeJS.ProcessEnv)).toEqual({ token: "k".repeat(43), source: "file", path: okFile });
    // An explicit option is the caller's responsibility (tests and embedders).
    expect(resolveInboxToken({ token: "opt", path: path() }, {} as NodeJS.ProcessEnv).token).toBe("opt");
  });

  test("createApp with a weak env token disables the inbox and fails the inboxAuth self-check", () => {
    const prev = process.env.SWIPEDECK_INBOX_TOKEN;
    process.env.SWIPEDECK_INBOX_TOKEN = "weak";
    const logs: string[] = [];
    try {
      const app = createApp({
        publicDir: resolve(import.meta.dir, "../../public"),
        allowedHosts: buildAllowedHosts(""),
        mediaPolicy: buildMediaPolicy({ roots: [dir] }),
        token: "s".repeat(43),
        inboxStorePath: null,
        providers: "inbox",
        lexiconPath: join(dir, "LEXICON.md"),
        botAvatars: new BotAvatars({ botsDir: join(dir, "nb"), assetsDir: join(dir, "na") }),
        log: (m) => logs.push(m),
      });
      expect(app.inbox).toBeNull();
      expect(app.selfTest.checks.inboxAuth).toBe(false);
      expect(logs.join("\n")).not.toContain("weak");
    } finally {
      if (prev === undefined) delete process.env.SWIPEDECK_INBOX_TOKEN;
      else process.env.SWIPEDECK_INBOX_TOKEN = prev;
    }
  });
});

describe("structured options", () => {
  test("parsePlainOption reads English labels like the Japanese ones", () => {
    expect(parsePlainOption("Effect: ships today ／ Agent: publishes v2 ／ You: nothing ／ Irreversible (version numbers cannot be reused)")).toEqual({
      reversible: "no",
      effect: "ships today",
      botDoes: "publishes v2",
      youDo: "nothing",
      why: "version numbers cannot be reused",
    });
    expect(parsePlainOption("Effect: waits\nYou: npm login\nReversible")).toEqual({ reversible: "yes", effect: "waits", youDo: "npm login" });
    expect(parsePlainOption("Irreversible: drops the table").why).toBe("drops the table");
    expect(parsePlainOption("Bot: x ／ 戻せない（理由）")).toEqual({ reversible: "no", botDoes: "x", why: "理由" });
    expect(parsePlainOption("irreversible")).toEqual({ reversible: "no" });
  });

  test("structured fields override detail, fill detail in, and drive kind / risk like the text grammar", () => {
    const parts = askToCardParts(
      {
        questions: [
          {
            prompt: "公開する？",
            options: [
              { label: "今すぐ公開", effect: "v2 が出る", agentDoes: "npm publish", youDo: "なし", reversible: false, why: "版番号は再利用できない" },
              { label: "待つ", detail: "起きること: 古い説明", effect: "今日は出ない", reversible: "yes" },
            ],
          },
        ],
      },
      false,
    );
    const right = parts.questions[0]!.choices.right!;
    expect(right.plain).toEqual({ reversible: "no", effect: "v2 が出る", botDoes: "npm publish", youDo: "なし", why: "版番号は再利用できない" });
    expect(right.detail).toBe("起きること: v2 が出る ／ Bot: npm publish ／ あなた: なし ／ 戻せない（版番号は再利用できない）");
    const left = parts.questions[0]!.choices.left!;
    expect(left.plain).toMatchObject({ effect: "今日は出ない", reversible: "yes" });
    expect(left.detail).toBe("起きること: 古い説明");
    expect(parts.risk).toEqual({ irreversible: true, why: "版番号は再利用できない", suspected: true });
    expect(parts.kind).toBe("confirm");
    // Irreversible without a reason: never red, always flagged.
    const noWhy = askToCardParts({ questions: [{ prompt: "x", options: [{ label: "a", reversible: "no" }, { label: "b" }] }] }, false);
    expect(noWhy.risk).toEqual({ irreversible: false, suspected: true });
    expect(noWhy.questions[0]!.choices.right!.detail).toBe("戻せない");
    // Matches the text grammar exactly.
    const text = askToCardParts({ questions: [{ prompt: "公開する？", options: [{ label: "今すぐ公開", detail: "起きること: v2 が出る ／ Bot: npm publish ／ あなた: なし ／ 戻せない（版番号は再利用できない）" }, { label: "待つ" }] }] }, false);
    expect(text.risk).toEqual(parts.risk);
    expect(text.questions[0]!.choices.right!.plain).toEqual(right.plain);
  });

  test("inbox validates structured fields and returns them (detail composed) in the ask view", () => {
    const n = normalizeAskInput({ title: "t", options: [{ label: "A", effect: "e", agentDoes: "d", botDoes: "ignored-alias", youDo: "y", reversible: true }] });
    expect(n.questions[0]!.options![0]).toMatchObject({ label: "A", effect: "e", agentDoes: "d", youDo: "y", reversible: "yes" });
    expect(() => normalizeAskInput({ title: "t", options: [{ label: "A", reversible: "maybe" }] })).toThrow("reversible");
    expect(() => normalizeAskInput({ title: "t", options: [{ label: "A", effect: 3 }] })).toThrow("effect must be a string");
    expect(() => normalizeAskInput({ title: "t", options: [{ label: "A", why: "x".repeat(501) }] })).toThrow("exceeds");
    const box = new GenericInbox({ storePath: null, register });
    const { ask } = box.create({ title: "t", options: [{ label: "消す", effect: "表が消える", reversible: "no", why: "バックアップなし" }, { label: "残す" }] });
    expect(ask.questions[0]!.options[0]).toEqual({ label: "消す", detail: "起きること: 表が消える ／ 戻せない（バックアップなし）", effect: "表が消える", reversible: "no", why: "バックアップなし" });
    const card = box.pendingCards()[0]!;
    expect(card.risk.irreversible).toBe(true);
  });
});

describe("code blocks", () => {
  test("fenced blocks are extracted (lang, capped, prose untouched, layer keys inside code ignored)", () => {
    const ctx = ["決めること: 直すか", "```diff", "- a", "+ b", "決めること: これはコード", "```", "本文", "~~~", "plain", "~~~"].join("\n");
    const l = parseLayers(ctx, "p");
    expect(l.decide).toBe("直すか");
    expect(l.codeBlocks).toEqual([{ lang: "diff", content: "- a\n+ b\n決めること: これはコード" }, { content: "plain" }]);
    expect(l.original).toBe(ctx);
    expect(parseLayers("no code", "p").codeBlocks).toBeUndefined();
    const many = Array.from({ length: 12 }, (_, i) => `\`\`\`\nblock ${i}\n\`\`\``).join("\n");
    expect(extractCodeBlocks(many).blocks).toHaveLength(CODE_BLOCKS_MAX);
    const big = extractCodeBlocks("```\n" + "x".repeat(9000) + "\n```").blocks[0]!.content;
    expect(big.length).toBeLessThanOrEqual(8002);
    expect(big.endsWith("…")).toBe(true);
    expect(extractCodeBlocks("```js\nunclosed\nstill").blocks).toEqual([{ lang: "js", content: "unclosed\nstill" }]);
  });

  test("`code` on POST /api/inbox/asks is validated and merged before fenced blocks", () => {
    expect(() => normalizeAskInput({ title: "t", code: "x" })).toThrow("code must be an array");
    expect(() => normalizeAskInput({ title: "t", code: [{ content: "" }] })).toThrow("content");
    expect(() => normalizeAskInput({ title: "t", code: [{ content: "x", lang: "<script>" }] })).toThrow("lang");
    expect(() => normalizeAskInput({ title: "t", code: Array.from({ length: 9 }, () => ({ content: "x" })) })).toThrow("at most");
    const box = new GenericInbox({ storePath: null, register });
    box.create({ title: "t", context: "```ts\nconst a = 1;\n```", code: [{ label: "a.diff\nb", lang: "DIFF", content: "- x\n+ y\n" }] });
    const card = box.pendingCards()[0]!;
    expect(card.layers.codeBlocks).toEqual([
      { label: "a.diff b", lang: "diff", content: "- x\n+ y" },
      { lang: "ts", content: "const a = 1;" },
    ]);
  });
});

describe("expiresAt", () => {
  test("expiresAt / timeoutSeconds become Card.expiresAt (bounded); bad values are refused", () => {
    const now = 1_000_000;
    expect(normalizeAskInput({ title: "t", expiresAt: now + 60_000 }, undefined, now).expiresAt).toBe(now + 60_000);
    expect(normalizeAskInput({ title: "t", timeoutSeconds: 30 }, undefined, now).expiresAt).toBe(now + 30_000);
    expect(normalizeAskInput({ title: "t", timeoutSeconds: 1 }, undefined, now).expiresAt).toBe(now + INBOX_EXPIRY_MIN_MS);
    expect(normalizeAskInput({ title: "t", expiresAt: now + 10 * INBOX_EXPIRY_MAX_MS }, undefined, now).expiresAt).toBe(now + INBOX_EXPIRY_MAX_MS);
    expect(normalizeAskInput({ title: "t", timeoutSeconds: 0 }, undefined, now).expiresAt).toBeUndefined();
    expect(normalizeAskInput({ title: "t" }, undefined, now).expiresAt).toBeUndefined();
    expect(() => normalizeAskInput({ title: "t", expiresAt: now - 1 }, undefined, now)).toThrow("future");
    expect(() => normalizeAskInput({ title: "t", expiresAt: "soon" }, undefined, now)).toThrow("finite");
    expect(() => normalizeAskInput({ title: "t", timeoutSeconds: Number.NaN }, undefined, now)).toThrow("finite");
  });

  test("the card and the ask view carry expiresAt through the HTTP inbox and survive a restart", async () => {
    const store = join(dir, "exp", "inbox.json");
    const app = createApp({
      publicDir: resolve(import.meta.dir, "../../public"),
      allowedHosts: buildAllowedHosts(""),
      mediaPolicy: buildMediaPolicy({ roots: [dir] }),
      token: "s".repeat(43),
      inboxToken: TOKEN,
      inboxStorePath: store,
      historyStorePath: null,
      providers: "inbox",
      lexiconPath: join(dir, "LEXICON.md"),
      botAvatars: new BotAvatars({ botsDir: join(dir, "nb"), assetsDir: join(dir, "na") }),
    });
    const exp = Date.now() + 120_000;
    const r = await (app as App).fetch(
      new Request(`${ORIGIN}/api/inbox/asks`, { method: "POST", headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ title: "期限つき", expiresAt: exp }) }),
    );
    const j = (await r.json()) as Json;
    expect(j.ask.expiresAt).toBe(exp);
    const q = (await (await app.fetch(new Request(`${ORIGIN}/api/queue`, { headers: { host: "127.0.0.1:4177" } }))).json()) as QueueResponse;
    expect(q.cards[0]!.expiresAt).toBe(exp);
    const again = new GenericInbox({ storePath: store, register });
    expect(again.pendingCards()[0]!.expiresAt).toBe(exp);
  });
});
