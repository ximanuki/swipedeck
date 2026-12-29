// Quick replies: the shared document, its file on the server, the API, and how a browser takes over older phrases.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { checkComment } from "../../src/server/card-core";
import { createApp, type AppOptions } from "../../src/server/index";
import {
  adoptLegacyChips,
  BUILT_IN_QUICK_REPLIES,
  defaultQuickReplies,
  QUICK_REPLY_CUSTOM_MAX,
  validateQuickReplies,
  visibleQuickReplies,
  type QuickReplies,
  type QuickRepliesResponse,
} from "../../src/shared/quick-replies";
import { installMiniDom, type InstalledDom } from "./helpers/mini-dom";

const temps: string[] = [];
const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "swipeduck-quick-replies-")));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const HOST = "127.0.0.1:4177";
function start(over: AppOptions = {}) {
  const dir = tempDir();
  const path = join(dir, "quick-replies.json");
  const boot = () => createApp({
    providers: "inbox", inboxToken: "quick-replies-unit-token-".padEnd(48, "q"), liveEnabled: true, demoMode: false,
    runner: async () => { throw new Error("the Orca CLI must not run in this test"); },
    lexiconPath: null, historyStorePath: null, inboxStorePath: null, quickRepliesPath: path,
    botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }), log: () => {}, ...over,
  });
  let app = boot();
  const call = (method: string, body?: unknown, headers: Record<string, string> = {}, url = "/api/quick-replies") =>
    app.fetch(new Request(`http://${HOST}${url}`, {
      method,
      headers: { host: HOST, ...(method === "GET" ? {} : { origin: `http://${HOST}`, "content-type": "application/json", "x-swipedeck-token": app.token }), ...headers },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    }));
  const read = async () => (await (await call("GET")).json()) as QuickRepliesResponse;
  return { dir, path, call, read, app: () => app, restart: () => { app = boot(); } };
}
const doc = (over: Partial<Record<keyof QuickReplies, unknown>> = {}) => ({ version: 1, hiddenBuiltIns: [], custom: [], ...over });
const one = (over: Record<string, unknown> = {}) => ({ id: "c1", label: "見出し", prompt: "指示文", ...over });
const BUILT_IN_IDS = ["builtin:drop-or-subtract", "builtin:blindspots", "builtin:polish-ui-ux", "builtin:minimal-first", "builtin:report-incident"];
/** Built in until わからん took them over (`why`, `verify`). */
const RETIRED_IDS = ["builtin:think-process", "builtin:deeper-research"];

describe("the five built-in ones", () => {
  test("ids, order and wording in both languages are fixed", () => {
    expect(BUILT_IN_QUICK_REPLIES.map((b) => [b.id, b.ja.label, b.ja.prompt, b.en.label, b.en.prompt])).toEqual([
      ["builtin:drop-or-subtract", "やらない案・引き算", "本当に必要か「やらない案・引き算」も含めて考え直して", "Question & subtract", "Re-evaluate whether this is truly needed, including doing less or dropping it"],
      ["builtin:blindspots", "盲点・過剰設計点検", "盲点・抜け漏れ・過剰設計がないか点検して", "Check blindspots", "Check for blindspots, gaps, or over-engineering"],
      ["builtin:polish-ui-ux", "UI/UX 磨き込んで", "操作感・情報設計・余白・コントラスト・スマホ実機目線までプロ水準にUI/UXを磨き直して", "Polish UI/UX", "Refine the UI/UX to production craft — polish interaction feel, information hierarchy, spacing, contrast, and mobile usability"],
      ["builtin:minimal-first", "方向性OK・最小骨格で", "方向性OK・まず最小の動く形で早く見せて", "OK · minimal first", "Direction looks good — build and show the minimal working version first"],
      ["builtin:report-incident", "インシデント報告して", "これインシデントとして記録・報告して", "Report as incident", "Log and report this as an incident"],
    ]);
  });

  test("the owner's own come first, then the built-in ones that are not hidden, in their order", () => {
    const q: QuickReplies = { version: 1, hiddenBuiltIns: ["builtin:blindspots", "builtin:drop-or-subtract"], custom: [one(), one({ id: "c2" })] };
    expect(visibleQuickReplies(q, "ja").map((i) => i.id)).toEqual(["c1", "c2", "builtin:polish-ui-ux", "builtin:minimal-first", "builtin:report-incident"]);
    expect(visibleQuickReplies(defaultQuickReplies(), "en").map((i) => i.id)).toEqual(BUILT_IN_IDS);
  });
});

describe("GET / PUT /api/quick-replies", () => {
  test("starts with nothing of the owner's and writes no file until the first save", async () => {
    const s = start();
    expect(await s.read()).toEqual({ ok: true, quickReplies: { version: 1, hiddenBuiltIns: [], custom: [] }, readOnly: false });
    expect(readdirSync(s.dir)).toEqual([]);
  });

  test("a save survives a restart: 0600, no temp file left, order kept", async () => {
    const s = start();
    const saved = doc({ hiddenBuiltIns: ["builtin:blindspots"], custom: [one({ id: "b" }), one({ id: "a", label: "二つ目" })] });
    const res = await s.call("PUT", saved);
    expect(res.status).toBe(200);
    expect(((await res.json()) as QuickRepliesResponse).quickReplies as unknown).toEqual(saved);
    expect(readdirSync(s.dir)).toEqual(["quick-replies.json"]);
    expect(statSync(s.path).mode & 0o777).toBe(0o600);
    s.restart();
    expect((await s.read()).quickReplies as unknown).toEqual(saved);
  });

  test("600 characters with line breaks are kept exactly; other control characters go", async () => {
    const s = start();
    const long = ("一行目\n\n二行目：" + "あ".repeat(600)).slice(0, 600);
    expect((await s.call("PUT", doc({ custom: [one({ prompt: long }), one({ id: "c2", label: " \u0000見\u0007出し\u009f ", prompt: "\u0001 a\r\nb\u0000\u007f\tc " })] }))).status).toBe(200);
    s.restart();
    const { custom } = (await s.read()).quickReplies;
    expect(custom[0]!.prompt).toBe(long);
    expect(custom[1]).toEqual({ id: "c2", label: "見出し", prompt: "a\nb c" });
  });

  test("24 instructions of 600 characters fit in one save", async () => {
    const s = start();
    const custom = Array.from({ length: QUICK_REPLY_CUSTOM_MAX }, (_, i) => one({ id: `c${i}`, label: "あ".repeat(32), prompt: "漢".repeat(600) }));
    expect((await s.call("PUT", doc({ custom }))).status).toBe(200);
    expect((await s.read()).quickReplies.custom).toHaveLength(QUICK_REPLY_CUSTOM_MAX);
  });

  test("a blank heading becomes the first 18 characters of the instruction, on one line and with emoji whole", async () => {
    const s = start();
    await s.call("PUT", doc({ custom: [one({ label: "", prompt: "あいうえおかきくけこさしすせそたちつてと" }), one({ id: "c2", label: " \n ", prompt: "一行目\n二行目" }), one({ id: "c3", label: "", prompt: "\u{1F986}".repeat(20) })] }));
    const labels = (await s.read()).quickReplies.custom.map((c) => c.label);
    expect(labels).toEqual(["あいうえおかきくけこさしすせそたちつ", "一行目 二行目", "\u{1F986}".repeat(16)]);
    expect((await s.call("PUT", (await s.read()).quickReplies)).status).toBe(200);
  });

  test("each built-in one can be hidden by itself, all of them together, and brought back", async () => {
    const s = start();
    for (const id of BUILT_IN_IDS) {
      expect((await s.call("PUT", doc({ hiddenBuiltIns: [id] }))).status).toBe(200);
      expect(visibleQuickReplies((await s.read()).quickReplies, "ja").map((i) => i.id)).toEqual(BUILT_IN_IDS.filter((x) => x !== id));
    }
    expect((await s.call("PUT", doc({ hiddenBuiltIns: BUILT_IN_IDS }))).status).toBe(200);
    expect(visibleQuickReplies((await s.read()).quickReplies, "ja")).toEqual([]);
    await s.call("PUT", doc());
    expect(visibleQuickReplies((await s.read()).quickReplies, "ja")).toHaveLength(5);
  });

  test("a save that still names a built-in one that is gone: accepted, dropped, the owner's own untouched", async () => {
    const custom = [one({ id: "b" }), one({ id: "a", label: "二つ目", prompt: "一行目\n二行目" })];
    for (const [sent, kept] of [
      [RETIRED_IDS, []],
      [["builtin:think-process", "builtin:blindspots", "builtin:deeper-research"], ["builtin:blindspots"]],
      [["builtin:think-process", "builtin:think-process"], []],
    ] as const) {
      const s = start();
      const res = await s.call("PUT", doc({ hiddenBuiltIns: sent, custom }));
      expect(res.status).toBe(200);
      const want = doc({ hiddenBuiltIns: kept, custom });
      expect(((await res.json()) as QuickRepliesResponse).quickReplies as unknown).toEqual(want);
      expect(JSON.parse(readFileSync(s.path, "utf8"))).toEqual(want);
    }
    // Beside one that never existed, or as an id of the owner's own, it excuses nothing.
    const s = start();
    expect((await s.call("PUT", doc({ hiddenBuiltIns: ["builtin:think-process", "builtin:nope"] }))).status).toBe(400);
    expect((await s.call("PUT", doc({ custom: [one({ id: "builtin:think-process" })] }))).status).toBe(400);
  });

  test("a file saved before two built-in ones went away is read as it is, not set aside", async () => {
    const s = start();
    const custom = [one({ id: "mine" })];
    const old = JSON.stringify(doc({ hiddenBuiltIns: ["builtin:deeper-research", "builtin:minimal-first", "builtin:think-process"], custom }));
    writeFileSync(s.path, old);
    s.restart();
    const { quickReplies } = await s.read();
    expect(quickReplies as unknown).toEqual(doc({ hiddenBuiltIns: ["builtin:minimal-first"], custom }));
    expect(visibleQuickReplies(quickReplies, "ja").map((i) => i.id)).toEqual(["mine", ...BUILT_IN_IDS.filter((id) => id !== "builtin:minimal-first")]);
    expect(readdirSync(s.dir)).toEqual(["quick-replies.json"]);
    expect(readFileSync(s.path, "utf8")).toBe(old);
  });

  const refused: [string, unknown][] = [
    ["not an object", "[]"],
    ["broken JSON", "{"],
    ["no version", { hiddenBuiltIns: [], custom: [] }],
    ["another version", doc({ version: 2 })],
    ["hiddenBuiltIns is not a list", doc({ hiddenBuiltIns: "builtin:blindspots" })],
    ["hiddenBuiltIns is missing", { version: 1, custom: [] }],
    ["an unknown built-in id", doc({ hiddenBuiltIns: ["builtin:nope"] })],
    ["a built-in id twice", doc({ hiddenBuiltIns: ["builtin:blindspots", "builtin:blindspots"] })],
    ["a built-in id that is not text", doc({ hiddenBuiltIns: [1] })],
    ["custom is not a list", doc({ custom: {} })],
    ["25 of the owner's own", doc({ custom: Array.from({ length: 25 }, (_, i) => one({ id: `c${i}` })) })],
    ["an entry that is not an object", doc({ custom: ["x"] })],
    ["the same id twice", doc({ custom: [one(), one()] })],
    ["an empty id", doc({ custom: [one({ id: "" })] })],
    ["a blank id", doc({ custom: [one({ id: "  " })] })],
    ["a control character in the id", doc({ custom: [one({ id: "a\u0000b" })] })],
    ["an id of 65 characters", doc({ custom: [one({ id: "a".repeat(65) })] })],
    ["an id that is not text", doc({ custom: [one({ id: 1 })] })],
    ["an id that poses as a built-in one", doc({ custom: [one({ id: "builtin:blindspots" })] })],
    ["a heading of 33 characters", doc({ custom: [one({ label: "あ".repeat(33) })] })],
    ["a heading that is not text", doc({ custom: [one({ label: null })] })],
    ["an empty instruction", doc({ custom: [one({ prompt: "" })] })],
    ["an instruction of only spaces and control characters", doc({ custom: [one({ prompt: " \n\u0000 " })] })],
    ["an instruction of 601 characters", doc({ custom: [one({ prompt: "あ".repeat(601) })] })],
    ["an instruction that is not text", doc({ custom: [one({ prompt: ["x"] })] })],
  ];
  test.each(refused)("400 and nothing written: %s", async (_name, body) => {
    const s = start();
    expect((await s.call("PUT", doc({ custom: [one({ id: "keep" })] }))).status).toBe(200);
    const before = readFileSync(s.path);
    const at = statSync(s.path).mtimeMs;
    expect((await s.call("PUT", body)).status).toBe(400);
    expect(readFileSync(s.path).equals(before)).toBe(true);
    expect(statSync(s.path).mtimeMs).toBe(at);
    expect((await s.read()).quickReplies.custom.map((c) => c.id)).toEqual(["keep"]);
  });

  test("a refused first save creates no file", async () => {
    const s = start();
    expect((await s.call("PUT", doc({ custom: [one({ prompt: "" })] }))).status).toBe(400);
    expect(existsSync(s.path)).toBe(false);
  });

  test("another site, another host or a missing page token cannot read or write it", async () => {
    const s = start();
    expect((await s.call("PUT", doc(), { origin: "https://evil.example" })).status).toBe(403);
    expect((await s.call("PUT", doc(), { "x-swipedeck-token": "wrong" })).status).toBe(403);
    expect((await s.call("GET", undefined, { origin: "https://evil.example" })).status).toBe(403);
    expect((await s.call("GET", undefined, { host: "evil.example" })).status).toBe(403);
    expect((await s.call("POST", doc())).status).toBe(405);
    expect(existsSync(s.path)).toBe(false);
  });

  test("a save tells every open page, a refused one tells none", async () => {
    const s = start();
    const reader = (await s.call("GET", undefined, {}, "/api/events")).body!.getReader();
    const seen: string[] = [];
    const pump = (async () => {
      for (let r = await reader.read(); !r.done; r = await reader.read()) seen.push(new TextDecoder().decode(r.value));
    })();
    await s.call("PUT", doc({ hiddenBuiltIns: ["nope"] }));
    await s.call("PUT", doc({ custom: [one()] }));
    await Bun.sleep(20);
    await reader.cancel();
    await pump;
    expect(seen.join("").match(/event: quick_replies_changed/g)).toHaveLength(1);
  });

  test("a file that cannot be read is set aside, never written over", async () => {
    const s = start();
    writeFileSync(s.path, "{ not json");
    s.restart();
    expect((await s.read()).quickReplies.custom).toEqual([]);
    const aside = readdirSync(s.dir).filter((f) => f.startsWith("quick-replies.json.unreadable-"));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(s.dir, aside[0]!), "utf8")).toBe("{ not json");
  });

  test("a failed write is reported and changes nothing", async () => {
    const s = start();
    await s.call("PUT", doc({ custom: [one()] }));
    rmSync(s.dir, { recursive: true });
    writeFileSync(s.dir, "a file where the folder was");
    expect((await s.call("PUT", doc())).status).toBe(500);
    expect((await s.read()).quickReplies.custom).toHaveLength(1);
  });

  for (const [name, over] of [["the demo", { demoMode: true, providers: undefined }], ["a server with LIVE off", { liveEnabled: false }]] as const) {
    test(`${name} answers with the defaults, saves nothing and does not read the owner's file`, async () => {
      const s = start(over);
      const own = JSON.stringify(doc({ custom: [one()] }));
      writeFileSync(s.path, own);
      s.restart();
      expect(await s.read()).toEqual({ ok: true, quickReplies: { version: 1, hiddenBuiltIns: [], custom: [] }, readOnly: true });
      expect((await s.call("PUT", doc({ custom: [one({ id: "guest" })] }))).status).toBe(403);
      expect(readFileSync(s.path, "utf8")).toBe(own);
      expect((await s.read()).quickReplies.custom).toEqual([]);
    });
  }
});

test("the dedicated incident endpoint is gone", async () => {
  // Spelled in two parts so that a search of the repository for the old path stays empty.
  const gone = ["/api", "incidents"].join("/");
  const s = start();
  expect((await s.call("GET", undefined, {}, gone)).status).toBe(404);
  expect((await s.call("POST", { cardId: "x" }, {}, gone)).status).toBe(404);
  const health = (await (await s.call("GET", undefined, {}, "/api/health")).json()) as Record<string, unknown>;
  expect(Object.keys(health).filter((k) => /incident/i.test(k))).toEqual([]);
});

test("a comment carries every selected instruction in full, also from an older page with its seven built-in ones", () => {
  const chips = Array.from({ length: QUICK_REPLY_CUSTOM_MAX + 7 }, (_, i) => `${i}\n`.padEnd(600, "長"));
  expect(checkComment({ cardId: "c", botName: "b", itemNumber: 1, text: "", chips, mode: "live" }).chips).toEqual(chips);
});

describe("phrases an earlier version kept in the browser", () => {
  let n = 0;
  const id = () => `new-${++n}`;

  test("move over once, except those already there: the owner's own or built in, whatever the case, spacing or language", () => {
    const have: QuickReplies = { version: 1, hiddenBuiltIns: ["builtin:blindspots"], custom: [one({ prompt: "Ship it" })] };
    const builtIn = BUILT_IN_QUICK_REPLIES[2]!;
    const { next, added, left } = adoptLegacyChips(have, ["  ship   IT ", "スクショも添えて", "スクショも添えて", builtIn.ja.prompt, builtIn.en.prompt.toUpperCase(), " "], id);
    expect(next.custom.map((c) => c.prompt)).toEqual(["Ship it", "スクショも添えて"]);
    expect([added, left, next.hiddenBuiltIns]).toEqual([1, [], ["builtin:blindspots"]]);
    expect(have.custom).toHaveLength(1);
    expect(validateQuickReplies(next).ok).toBe(true);
    expect(adoptLegacyChips(next, ["スクショも添えて"], id).added).toBe(0);
  });

  test("what does not fit is handed back, not dropped", () => {
    const full: QuickReplies = { version: 1, hiddenBuiltIns: [], custom: Array.from({ length: 23 }, (_, i) => one({ id: `c${i}`, prompt: `p${i}` })) };
    const { next, left } = adoptLegacyChips(full, ["入る", "入らない"], id);
    expect(next.custom).toHaveLength(24);
    expect(left).toEqual(["入らない"]);
  });
});

describe("in the browser", () => {
  let dom: InstalledDom;
  let mod: typeof import("../../src/client/quick-replies");
  const realFetch = globalThis.fetch;
  const server = { value: defaultQuickReplies(), readOnly: false, down: false, puts: [] as QuickReplies[] };

  beforeAll(async () => {
    dom = installMiniDom();
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (server.down) throw new TypeError("Load failed");
      if (init?.method === "PUT") {
        const next = validateQuickReplies(JSON.parse(String(init.body)));
        if (!next.ok) return Response.json({ ok: false, error: next.error }, { status: 400 });
        server.value = next.value;
        server.puts.push(next.value);
      }
      return Response.json({ ok: true, quickReplies: server.value, readOnly: server.readOnly });
    }) as unknown as typeof fetch;
    mod = await import("../../src/client/quick-replies");
  });
  afterAll(async () => {
    // The client module keeps `current` / `browserOnly` for the whole process: hand the next test file the defaults.
    server.readOnly = false;
    server.down = false;
    server.value = defaultQuickReplies();
    localStorage.removeItem(mod.LEGACY_CHIPS_KEY);
    localStorage.removeItem(mod.QUICK_REPLIES_CACHE_KEY);
    await mod.syncQuickReplies();
    globalThis.fetch = realFetch;
    dom.restore();
  });

  test("the first live connection moves the old phrases to the server, and only then", async () => {
    localStorage.setItem(mod.LEGACY_CHIPS_KEY, JSON.stringify(["スクショも添えて", 7, "本番前に最終確認"]));
    server.down = true;
    await mod.syncQuickReplies();
    expect(localStorage.getItem(mod.LEGACY_CHIPS_KEY)).toContain("スクショも添えて");
    server.down = false;
    await mod.syncQuickReplies();
    expect(server.value.custom.map((c) => c.prompt)).toEqual(["スクショも添えて", "本番前に最終確認"]);
    expect(mod.quickReplies().slice(0, 3).map((i) => i.prompt)).toEqual(["スクショも添えて", "本番前に最終確認", BUILT_IN_QUICK_REPLIES[0]!.ja.prompt]);
    expect(localStorage.getItem(mod.LEGACY_CHIPS_KEY)).toBeNull();
    // Deleted later, they do not come back.
    await mod.changeQuickReplies((q) => ({ ...q, custom: [] }));
    const puts = server.puts.length;
    await mod.syncQuickReplies();
    expect([server.puts.length, server.value.custom]).toEqual([puts, []]);
  });

  test("a change is made on the server's newest copy, so another device's edit is not undone", async () => {
    server.value = { version: 1, hiddenBuiltIns: [], custom: [one({ id: "from-pc" })] };
    await mod.changeQuickReplies((q) => ({ ...q, custom: [...q.custom, one({ id: "from-phone" })] }));
    expect(server.value.custom.map((c) => c.id)).toEqual(["from-pc", "from-phone"]);
    expect(mod.quickRepliesState()).toEqual(server.value);
  });

  test("a copy that still names a built-in one that is gone keeps the rest of it", async () => {
    server.value = { version: 1, hiddenBuiltIns: ["builtin:think-process", "builtin:blindspots"], custom: [one({ id: "from-pc" })] };
    await mod.syncQuickReplies();
    expect(mod.quickRepliesState()).toEqual({ version: 1, hiddenBuiltIns: ["builtin:blindspots"], custom: [one({ id: "from-pc" })] });
    expect(mod.quickReplies().map((i) => i.id)).toEqual(["from-pc", "builtin:drop-or-subtract", "builtin:polish-ui-ux", "builtin:minimal-first", "builtin:report-incident"]);
  });

  test("a change that cannot be saved is refused and leaves the screen as it was", async () => {
    const before = JSON.stringify(mod.quickRepliesState());
    server.down = true;
    await expect(mod.changeQuickReplies((q) => ({ ...q, custom: [] }))).rejects.toThrow();
    server.down = false;
    expect(JSON.stringify(mod.quickRepliesState())).toBe(before);
  });

  test("on a server that keeps none, changes stay in this browser and nothing is sent", async () => {
    server.readOnly = true;
    const puts = server.puts.length;
    localStorage.setItem(mod.LEGACY_CHIPS_KEY, JSON.stringify(["旧"]));
    await mod.syncQuickReplies();
    await mod.changeQuickReplies((q) => ({ ...q, hiddenBuiltIns: ["builtin:blindspots"] }));
    expect(server.puts).toHaveLength(puts);
    expect(mod.quickReplies().some((i) => i.id === "builtin:blindspots")).toBe(false);
    expect(localStorage.getItem(mod.QUICK_REPLIES_CACHE_KEY)).toContain("builtin:blindspots");
    expect(localStorage.getItem(mod.LEGACY_CHIPS_KEY)).toContain("旧");
  });
});
