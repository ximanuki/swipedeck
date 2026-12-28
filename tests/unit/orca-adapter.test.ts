import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MediaRegistry } from "../../src/server/security";
import { CLARIFY_REASON_IDS } from "../../src/shared/clarify-reasons";
import { NOTE_MAX, type Card } from "../../src/shared/types";
import {
  buildChoices,
  buildDecisionMessage,
  checkClarify,
  FIXED_CHOICES,
  OPEN_CHOICES,
  clearDirective,
  collectActiveMedia,
  collectMedia,
  extractInlineMediaPaths,
  stripInlineMediaMentions,
  DEFAULT_ORCA_FROM,
  DispatchError,
  formatAnswerMessage,
  formatClarifyMessage,
  formatCommentMessage,
  formatDecisionMessage,
  latestActiveTurnText,
  mapItemToCard,
  BOT_NAME_RE,
  isValidBotName,
  mapBounded,
  QUEUE_CONCURRENCY,
  OrcaAdapter,
  parseJson,
  selectActiveMediaEvents,
  type RawEvent,
  type RawItem,
  type RunResult,
  type Runner,
} from "../../src/server/orca-adapter";

const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ id: "x", ok: true, result }), stderr: "" });

const ITEM: RawItem = {
  number: 89,
  owner: { name: "ReleaseBot" },
  title: "次期基盤リリース",
  doneMeans: "main マージ可否を判断できる",
  status: "needs_you",
  chat: { id: "c", kind: "home", title: "Home" },
  question: {
    eventId: "e1333",
    text: "本文",
    gist: "要旨",
    decisions: [
      {
        question: "統合してよいですか?",
        replies: [
          { label: "A マージして進む", recommended: false },
          { label: "B マージで止める", detail: "確認を挟む", recommended: true },
          { label: "C 先に確認", recommended: false },
        ],
      },
    ],
  },
  links: [{ kind: "url", ref: "https://example.com/issues/89", title: "ISSUE-89" }, { kind: "file", ref: "/etc/passwd", title: "p" }],
};

function fakeRunner(calls: string[][], extra?: (args: string[]) => ReturnType<Runner> | undefined): Runner {
  return async (args) => {
    calls.push(args);
    const custom = extra?.(args);
    if (custom) return custom;
    const cmd = args.filter((a) => !a.startsWith("--")).slice(0, 3).join(" ");
    if (cmd === "bot list") return ok({ bots: [{ id: "1", name: "ReleaseBot", paused: false, chats: { count: 4 } }, { id: "2", name: "OpsBot", paused: true, chats: { count: 1 } }, { id: "3", name: "bad;name", paused: false }] });
    if (cmd === "bot item list") {
      const bot = args[args.indexOf("--bot") + 1];
      if (bot === "ReleaseBot") return ok({ items: [ITEM], counts: { needs_you: 1, in_progress: 2 } });
      return ok({ items: [], counts: { in_progress: 0 } });
    }
    if (cmd === "bot item show") return ok({ item: ITEM, events: [{ id: "e1", data: { images: [{ path: "/img/a.png", name: "a.png", bytes: 10 }] } }] });
    if (args[0] === "orchestration" && args[1] === "send") return { code: 0, stdout: "{}", stderr: "" };
    return { code: 2, stdout: "", stderr: "unknown" };
  };
}

const register = (p: string) => (p.startsWith("/img/") ? { id: "0".repeat(32), mime: "image/png", size: 10 } : null);

describe("buildChoices (legacy question.decisions)", () => {
  test("3 replies -> recommended on the right, the rest left/up, down is a wall", () => {
    const { mode, choices, more } = buildChoices(ITEM.question!.decisions);
    expect(mode).toBe("dynamic");
    expect(choices.right?.label).toBe("B マージで止める");
    expect(choices.right?.recommended).toBe(true);
    expect(choices.right?.detail).toBe("確認を挟む");
    expect(choices.right?.replyIndex).toBe(1);
    expect(choices.left?.label).toBe("A マージして進む");
    expect(choices.up?.label).toBe("C 先に確認");
    expect(choices.down).toBeNull();
    expect(more).toEqual([]);
  });
  test("no recommended reply -> index 0 goes right; up is a wall", () => {
    const { choices } = buildChoices([{ replies: [{ label: "x" }, { label: "y" }] }]);
    expect(choices.right?.label).toBe("x");
    expect(choices.left?.label).toBe("y");
    expect(choices.up).toBeNull();
    expect(choices.down).toBeNull();
  });
  test("the 4th reply goes to down, the 5th onwards to the tap rows", () => {
    const { mode, choices, more } = buildChoices([{ replies: [{ label: "a" }, { label: "b" }, { label: "c" }, { label: "d", recommended: true }, { label: "e" }] }]);
    expect(mode).toBe("dynamic");
    expect([choices.right?.label, choices.left?.label, choices.up?.label, choices.down?.label]).toEqual(["d", "a", "b", "c"]);
    expect(choices.down).toMatchObject({ kind: "reply", replyIndex: 2 });
    expect(more.map((m) => [m.label, m.replyIndex])).toEqual([["e", 4]]);
  });
  test("fewer than 2 replies -> fixed 承認 / ボツ / 神, down is a wall", () => {
    for (const d of [undefined, [], [{ replies: [{ label: "only" }] }]]) {
      const { mode, choices } = buildChoices(d as never);
      expect(mode).toBe("fixed");
      expect([choices.right?.label, choices.left?.label, choices.up?.label]).toEqual(["承認", "ボツ", "神"]);
      expect(choices.down).toBeNull();
    }
    expect(FIXED_CHOICES.down).toBeNull();
    expect(OPEN_CHOICES.down).toBeNull();
  });
});

describe("mapItemToCard", () => {
  test("maps the verified Orca fields", () => {
    const card = mapItemToCard("ReleaseBot", ITEM, [{ data: { images: [{ path: "/img/a.png", name: "a.png" }] } }], register);
    expect(card.id).toBe("orca:ReleaseBot:89");
    expect(card.itemNumber).toBe(89);
    expect(card.botName).toBe("ReleaseBot");
    expect(card.question).toBe("統合してよいですか?");
    expect(card.gist).toBe("要旨");
    expect(card.body).toBe("本文");
    expect(card.eventId).toBe("e1333");
    expect(card.media).toHaveLength(1);
    expect(card.media[0]!.url).toBe(`/api/media/${"0".repeat(32)}`);
    expect(JSON.stringify(card)).not.toContain("/img/a.png");
    expect(card.links[0]!.url).toBe("https://example.com/issues/89");
    expect(card.links[1]!.url).toBeUndefined();
  });
  test("collectMedia drops paths the registry refuses and de-duplicates", () => {
    const media = collectMedia(
      [{ data: { images: [{ path: "/img/a.png" }, { path: "/home/u/.ssh/id_rsa" }], files: [{ path: "/img/a.png" }] } }],
      register,
    );
    expect(media).toHaveLength(1);
  });
});

describe("OrcaAdapter.fetchQueue", () => {
  test("uses argv arrays, collects LED counts, and calls item show per item", async () => {
    const calls: string[][] = [];
    const a = new OrcaAdapter(fakeRunner(calls), register);
    const { bots, cards } = await a.fetchQueue();
    expect(calls[0]).toEqual(["bot", "list", "--json"]);
    expect(calls).toContainEqual(["bot", "item", "list", "--bot", "ReleaseBot", "--status", "needs-you,in-progress", "--json"]);
    expect(calls).toContainEqual(["bot", "item", "show", "89", "--json"]);
    // Invalid bot names are never passed to the CLI.
    expect(calls.flat()).not.toContain("bad;name");
    const rel = bots.find((b) => b.name === "ReleaseBot")!;
    expect(rel.needsYou).toBe(1);
    expect(rel.inProgress).toBe(2);
    expect(rel.led).toBe("needs-you");
    expect(bots.find((b) => b.name === "OpsBot")!.led).toBe("paused");
    expect(cards).toHaveLength(1);
    expect(cards[0]!.mode).toBe("dynamic");
  });
  test("parseJson rejects error envelopes", () => {
    expect(() => parseJson('{"ok":false,"error":{"code":"x"}}')).toThrow();
  });
});

describe("OrcaAdapter dispatch", () => {
  async function loaded(calls: string[][], extra?: Parameters<typeof fakeRunner>[1]) {
    const a = new OrcaAdapter(fakeRunner(calls, extra), register);
    await a.fetchQueue();
    calls.length = 0;
    return a;
  }
  const base = { cardId: "orca:ReleaseBot:89", botName: "ReleaseBot", itemNumber: 89 };

  test("SANDBOX never runs the Orca CLI", async () => {
    const calls: string[][] = [];
    const a = await loaded(calls);
    const r1 = await a.dispatchDecision({ ...base, direction: "right", mode: "live", confirmLive: true }, "sandbox");
    const r2 = await a.dispatchDecision({ ...base, direction: "right", mode: "sandbox" }, "live");
    const r3 = await a.dispatchComment({ ...base, text: "hi", chips: [], mode: "sandbox" }, "sandbox");
    expect([r1.sent, r2.sent, r3.sent]).toEqual([false, false, false]);
    expect(r1.sandbox && r2.sandbox && r3.sandbox).toBe(true);
    expect(calls).toHaveLength(0);
  });

  test("LIVE requires confirmLive: true", async () => {
    const calls: string[][] = [];
    const a = await loaded(calls);
    await expect(a.dispatchDecision({ ...base, direction: "right", mode: "live" }, "live")).rejects.toMatchObject({ code: "confirm_live" });
    expect(calls).toHaveLength(0);
  });

  test("rejects unknown bots, bad names and non-positive item numbers", async () => {
    const calls: string[][] = [];
    const a = await loaded(calls);
    const live = { direction: "right" as const, mode: "live" as const, confirmLive: true };
    await expect(a.dispatchDecision({ ...base, ...live, botName: "Ghost" }, "live")).rejects.toMatchObject({ code: "unknown_bot" });
    await expect(a.dispatchDecision({ ...base, ...live, botName: "ReleaseBot; rm -rf ~" }, "live")).rejects.toMatchObject({ code: "bad_bot" });
    await expect(a.dispatchDecision({ ...base, ...live, botName: "--to" }, "live")).rejects.toBeInstanceOf(DispatchError);
    for (const n of [0, -1, 1.5, Number.NaN]) {
      await expect(a.dispatchDecision({ ...base, ...live, itemNumber: n }, "live")).rejects.toMatchObject({ code: "bad_item" });
    }
    await expect(a.dispatchDecision({ ...base, ...live, itemNumber: "89" as unknown as number }, "live")).rejects.toMatchObject({ code: "bad_item" });
    await expect(a.dispatchDecision({ ...base, ...live, itemNumber: 90 }, "live")).rejects.toMatchObject({ code: "unknown_card" });
    await expect(a.dispatchDecision({ ...base, ...live, note: 5 as never }, "live")).rejects.toMatchObject({ code: "bad_note" });
    await expect(a.dispatchDecision({ ...base, ...live, note: "長".repeat(NOTE_MAX + 1) }, "live")).rejects.toMatchObject({ code: "too_long" });
    await expect(a.dispatchDecision({ ...base, ...live, direction: "diagonal" as never }, "live")).rejects.toMatchObject({ code: "bad_direction" });
    expect(calls).toHaveLength(0);
  });

  test("LIVE send: argv array with a 0600 temp body file that is removed afterwards", async () => {
    const calls: string[][] = [];
    let seen: { path: string; mode: number; body: string } | null = null;
    const a = await loaded(calls, (args) => {
      if (args[0] === "orchestration") {
        const path = args[args.indexOf("--body-file") + 1]!;
        seen = { path, mode: statSync(path).mode & 0o777, body: readFileSync(path, "utf8") };
        return Promise.resolve({ code: 0, stdout: "{}", stderr: "" });
      }
      return undefined;
    });
    const r = await a.dispatchDecision({ ...base, direction: "right", mode: "live", confirmLive: true }, "live");
    expect(r.sent).toBe(true);
    // M3: exactly one live re-read of the item, then exactly one send.
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(["bot", "item", "show", "89", "--json"]);
    const args = calls[1]!;
    expect(args.slice(0, 11)).toEqual(["orchestration", "send", "--from", "swipeduck", "--to", "bot:ReleaseBot", "--item", "89", "--type", "handoff", "--subject"]);
    expect(args[12]).toBe("--body-file");
    expect(seen!.mode).toBe(0o600);
    expect(seen!.body).toContain("統合してよいですか? → B マージで止める");
    expect(seen!.body).toContain("右スワイプ");
    const last = seen!.body.trim().split("\n").pop()!;
    expect(JSON.parse(last.replace(/^swipedeck: /, ""))).toEqual({ v: 1, item: 89, ask: "e1333", answers: [{ q: 0, option: 1, label: "B マージで止める" }], via: "swipe-right", note: null });
    expect(existsSync(seen!.path)).toBe(false);
  });

  test("temp file is removed even when the CLI fails", async () => {
    const calls: string[][] = [];
    let path = "";
    const a = await loaded(calls, (args) => {
      if (args[0] === "orchestration") {
        path = args[args.indexOf("--body-file") + 1]!;
        return Promise.resolve({ code: 1, stdout: "", stderr: "boom" });
      }
      return undefined;
    });
    await expect(a.dispatchDecision({ ...base, direction: "left", mode: "live", confirmLive: true }, "live")).rejects.toMatchObject({ code: "orca_failed" });
    expect(path).not.toBe("");
    expect(existsSync(path)).toBe(false);
  });

  test("down on a 3-reply card is a wall: refused, the CLI never runs", async () => {
    const calls: string[][] = [];
    const a = await loaded(calls);
    await expect(a.dispatchDecision({ ...base, direction: "down", mode: "live", confirmLive: true }, "live")).rejects.toMatchObject({ code: "wall" });
    expect(calls).toHaveLength(0);
  });

  test("fixed-mode down is a wall too: refused, the CLI never runs", async () => {
    const calls: string[][] = [];
    const fixedItem = { ...ITEM, number: 7, question: { text: "t", decisions: [] } };
    const a = new OrcaAdapter(
      fakeRunner(calls, (args) => {
        if (args[2] === "list" && args.includes("ReleaseBot")) return Promise.resolve(ok({ items: [fixedItem] }));
        if (args[2] === "show") return Promise.resolve(ok({ item: fixedItem, events: [] }));
        return undefined;
      }),
      register,
    );
    await a.fetchQueue();
    calls.length = 0;
    await expect(a.dispatchDecision({ cardId: "orca:ReleaseBot:7", botName: "ReleaseBot", itemNumber: 7, direction: "down", mode: "live", confirmLive: true }, "live")).rejects.toMatchObject({ code: "wall" });
    expect(calls).toHaveLength(0);
  });

  test("comment validation and LIVE comment send", async () => {
    const calls: string[][] = [];
    const a = await loaded(calls);
    await expect(a.dispatchComment({ ...base, text: "  ", chips: [], mode: "live", confirmLive: true }, "live")).rejects.toMatchObject({ code: "empty" });
    await expect(a.dispatchComment({ ...base, text: "x".repeat(4001), chips: [], mode: "live", confirmLive: true }, "live")).rejects.toMatchObject({ code: "too_long" });
    const r = await a.dispatchComment({ ...base, text: "もう少し詰めて", chips: ["急ぎで"], mode: "live", confirmLive: true }, "live");
    expect(r.sent).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(["bot", "item", "show", "89", "--json"]);
    expect(calls[1]!.slice(0, 6)).toEqual(["orchestration", "send", "--from", "swipeduck", "--to", "bot:ReleaseBot"]);
  });

  test("--from sender: opts.from, then SWIPEDECK_ORCA_FROM, then the default", async () => {
    const prev = process.env.SWIPEDECK_ORCA_FROM;
    try {
      delete process.env.SWIPEDECK_ORCA_FROM;
      expect(new OrcaAdapter(fakeRunner([]), register).sender).toBe(DEFAULT_ORCA_FROM);
      expect(DEFAULT_ORCA_FROM).toBe("swipeduck");

      const calls: string[][] = [];
      const a = new OrcaAdapter(fakeRunner(calls), register, { from: " deck-bridge.1 " });
      expect(a.sender).toBe("deck-bridge.1");
      await a.fetchQueue();
      calls.length = 0;
      await a.dispatchDecision({ ...base, direction: "right", mode: "live", confirmLive: true }, "live");
      expect(calls[0]!.slice(0, 3)).toEqual(["bot", "item", "show"]);
      expect(calls[1]!.slice(0, 4)).toEqual(["orchestration", "send", "--from", "deck-bridge.1"]);

      process.env.SWIPEDECK_ORCA_FROM = "term_abc:1";
      expect(new OrcaAdapter(fakeRunner([]), register).sender).toBe("term_abc:1");
      expect(new OrcaAdapter(fakeRunner([]), register, { from: "explicit" }).sender).toBe("explicit");
    } finally {
      if (prev === undefined) delete process.env.SWIPEDECK_ORCA_FROM;
      else process.env.SWIPEDECK_ORCA_FROM = prev;
    }
  });

  test("--from sender: unsafe handles are rejected at construction", () => {
    const prev = process.env.SWIPEDECK_ORCA_FROM;
    try {
      for (const bad of ["--to", "bad sender", "", "   ", "-x", "a;b", "x".repeat(65)]) {
        expect(() => new OrcaAdapter(fakeRunner([]), register, { from: bad })).toThrow("invalid SWIPEDUCK_ORCA_FROM sender handle");
      }
      process.env.SWIPEDECK_ORCA_FROM = "--to";
      expect(() => new OrcaAdapter(fakeRunner([]), register)).toThrow("invalid SWIPEDUCK_ORCA_FROM sender handle");
    } finally {
      if (prev === undefined) delete process.env.SWIPEDECK_ORCA_FROM;
      else process.env.SWIPEDECK_ORCA_FROM = prev;
    }
  });

  test("formatDecisionMessage writes Japanese and caps the subject", () => {
    const card = mapItemToCard("ReleaseBot", { ...ITEM, title: "長".repeat(200) }, [], register);
    const m = formatDecisionMessage(card, "right", "大事なのは本質情報");
    expect(m.subject.length).toBeLessThanOrEqual(80);
    expect(m.body).toContain("右スワイプ＋ひとこと");
    expect(m.body).toContain("ひとこと: 大事なのは本質情報");
    expect(m.body).toContain('"note":"大事なのは本質情報"');
    expect(() => formatDecisionMessage(card, "down")).toThrow();
  });
});

describe("active-turn media scoping (selectActiveMediaEvents / collectActiveMedia)", () => {
  // Distinct opaque ids per path; anything outside /img/ is refused like a credential path.
  const reg = (p: string) => (p.startsWith("/img/") ? { id: Bun.hash(p).toString(16).padStart(32, "0").slice(0, 32), mime: "image/png", size: 10 } : null);
  const img = (id: string, path: string, extra: Partial<RawEvent> = {}): RawEvent => ({ id, kind: "commented", ...extra, data: { ...(extra.data ?? {}), images: [{ path, name: path.split("/").pop() }] } });
  const ask = (id: string, extra: Partial<RawEvent["data"]> = {}): RawEvent => ({ id, kind: "commented", data: { text: "どちらにしますか", ask: { questions: [{ prompt: "どちら?", options: [{ label: "A" }, { label: "B" }] }] }, ...extra } as RawEvent["data"] });
  const names = (events: RawEvent[] | undefined, target?: string) => collectActiveMedia(events, target, reg).map((m) => m.name);

  test("1. the ask event's own media wins: only that event, never older attachments", () => {
    const events = [img("e1", "/img/old.png"), { ...ask("e2"), data: { ...ask("e2").data, images: [{ path: "/img/now.png", name: "now.png" }] } }];
    expect(selectActiveMediaEvents(events, "e2", reg).map((e) => e.id)).toEqual(["e2"]);
    expect(names(events, "e2")).toEqual(["now.png"]);
  });

  test("2. otherwise the most recent media event right before the ask (one event only)", () => {
    const events = [img("e1", "/img/older.png"), { id: "e2", kind: "commented", data: { text: "進捗" } }, img("e3", "/img/latest.png"), ask("e4")];
    expect(selectActiveMediaEvents(events, "e4", reg).map((e) => e.id)).toEqual(["e3"]);
    expect(names(events, "e4")).toEqual(["latest.png"]);
  });

  test("3. an owner comment is a cycle boundary: media behind it is history", () => {
    const events = [img("e1", "/img/history.png"), { id: "e2", kind: "commented", actor: { kind: "owner" }, data: { text: "直して" } }, ask("e3")];
    expect(selectActiveMediaEvents(events, "e3", reg)).toEqual([]);
    expect(names(events, "e3")).toEqual([]);
    // An owner event's own attachments are never picked up either.
    const ownerMedia = [img("o1", "/img/owner.png", { actor: { kind: "owner" } }), ask("o2")];
    expect(names(ownerMedia, "o2")).toEqual([]);
  });

  test("4. no target ask: scan from the newest event; answers, earlier asks and leaving needs-you stop it", () => {
    expect(names([img("e1", "/img/a.png"), img("e2", "/img/b.png")], undefined)).toEqual(["b.png"]);
    expect(names([img("e1", "/img/a.png"), img("e2", "/img/b.png")], "missing")).toEqual(["b.png"]);
    expect(names([img("e1", "/img/a.png"), { id: "e2", kind: "commented", data: { answers: "e0" } }], undefined)).toEqual([]);
    expect(names([img("e1", "/img/a.png"), { id: "e2", kind: "status", data: { from: "needs_you", to: "in_progress" } }], undefined)).toEqual([]);
    expect(names([img("e1", "/img/a.png"), ask("e2"), ask("e3")], "e3")).toEqual([]);
    expect(names([], "e1")).toEqual([]);
    expect(names(undefined, undefined)).toEqual([]);
  });

  test("5. refused paths do not count: the scan moves to the next valid event before the boundary", () => {
    const events = [
      { id: "e1", kind: "commented", actor: { kind: "owner" }, data: { text: "前回の返事" } },
      img("e2", "/img/valid.png"),
      img("e3", "/home/u/.ssh/id_ed25519"),
      { id: "e4", kind: "commented", data: { files: [{ path: "/etc/passwd", name: "passwd" }] } },
      ask("e5"),
    ] as RawEvent[];
    expect(selectActiveMediaEvents(events, "e5", reg).map((e) => e.id)).toEqual(["e2"]);
    expect(names(events, "e5")).toEqual(["valid.png"]);
  });

  test("mapItemToCard uses the pending ask as the target: historical attachments never reach the card", () => {
    const item: RawItem = { number: 7, owner: { name: "DesignBot" }, title: "t", status: "needs_you" };
    const events: RawEvent[] = [
      img("h1", "/img/round-a.png"),
      ask("h2"),
      { id: "h3", kind: "commented", actor: { kind: "owner" }, data: { answers: "h2", text: "A" } },
      ask("h4"),
    ];
    const card = mapItemToCard("DesignBot", item, events, reg);
    expect(card.eventId).toBe("h4");
    expect(card.media).toEqual([]);
    const withNew = mapItemToCard("DesignBot", item, [...events.slice(0, 3), img("h4a", "/img/round-b.png"), ask("h4")], reg);
    expect(withNew.media.map((m) => m.name)).toEqual(["round-b.png"]);
  });
});

describe("nextCursor pagination", () => {
  const pageItem = (n: number): RawItem => ({ number: n, owner: { name: "ReleaseBot" }, title: `#${n}`, status: "needs_you" });

  test("bot item show follows --after pages, appends events in order and keeps the newest item", async () => {
    const calls: string[][] = [];
    const a = new OrcaAdapter(async (args) => {
      calls.push(args);
      const after = args.includes("--after") ? args[args.indexOf("--after") + 1] : null;
      if (after === null) return ok({ item: { ...pageItem(5), title: "old" }, events: [{ id: "p1" }, { id: "p2" }], nextCursor: "c1" });
      if (after === "c1") return ok({ item: { ...pageItem(5), title: "new" }, events: [{ id: "p3" }], nextCursor: "c2" });
      if (after === "c2") return ok({ events: [{ id: "p4" }], nextCursor: null });
      return { code: 2, stdout: "", stderr: "unexpected" };
    }, register);
    const shown = await a.fetchItemWithEvents(5);
    expect(calls).toEqual([
      ["bot", "item", "show", "5", "--json"],
      ["bot", "item", "show", "5", "--after", "c1", "--json"],
      ["bot", "item", "show", "5", "--after", "c2", "--json"],
    ]);
    expect(shown.events!.map((e) => e.id)).toEqual(["p1", "p2", "p3", "p4"]);
    expect(shown.item!.title).toBe("new");
  });

  test("a repeated cursor ends the loop (no endless paging), an empty cursor stops at once", async () => {
    let n = 0;
    const a = new OrcaAdapter(async (args) => {
      n++;
      if (n > 50) return { code: 2, stdout: "", stderr: "runaway" };
      if (!args.includes("--after")) return ok({ item: pageItem(6), events: [{ id: "q0" }], nextCursor: "loop" });
      const after = args[args.indexOf("--after") + 1];
      return ok({ events: [{ id: `q-${after}` }], nextCursor: after === "loop" ? "loop2" : "loop" });
    }, register);
    const shown = await a.fetchItemWithEvents(6);
    expect(n).toBe(3);
    expect(shown.events!.map((e) => e.id)).toEqual(["q0", "q-loop", "q-loop2"]);

    let m = 0;
    const b = new OrcaAdapter(async () => {
      m++;
      return ok({ item: pageItem(7), events: [], nextCursor: "" });
    }, register);
    await b.fetchItemWithEvents(7);
    expect(m).toBe(1);
  });

  test("bot item list follows --cursor pages, de-duplicates by number and every item reaches the queue", async () => {
    const calls: string[][] = [];
    const a = new OrcaAdapter(async (args) => {
      calls.push(args);
      const cmd = args.filter((x) => !x.startsWith("--")).slice(0, 3).join(" ");
      if (cmd === "bot list") return ok({ bots: [{ id: "1", name: "ReleaseBot" }] });
      if (cmd === "bot item list") {
        const cur = args.includes("--cursor") ? args[args.indexOf("--cursor") + 1] : null;
        if (cur === null) return ok({ items: [pageItem(1), pageItem(2)], counts: { needs_you: 3, in_progress: 1 }, nextCursor: "k1" });
        if (cur === "k1") return ok({ items: [pageItem(2), pageItem(3)], nextCursor: "k1" });
      }
      if (cmd === "bot item show") return ok({ item: pageItem(Number(args[3])), events: [] });
      return { code: 2, stdout: "", stderr: "unexpected" };
    }, register);
    const { bots, cards } = await a.fetchQueue();
    expect(calls).toContainEqual(["bot", "item", "list", "--bot", "ReleaseBot", "--status", "needs-you,in-progress", "--cursor", "k1", "--json"]);
    expect(calls.filter((c) => c.includes("--cursor"))).toHaveLength(1);
    expect(cards.map((c) => c.itemNumber)).toEqual([1, 2, 3]);
    expect(bots[0]!.needsYou).toBe(3);
    expect(bots[0]!.inProgress).toBe(1);
  });
});

describe("原文 of the active turn", () => {
  const item: RawItem = { number: 12, owner: { name: "DesignBot" }, title: "t", description: "古い説明（item を作った時のまま）", status: "needs_you" };

  test("pending ask without context: the ask event's own text wins over the stale description", () => {
    const events: RawEvent[] = [
      { id: "a1", kind: "commented", actor: { kind: "bot" }, data: { text: "今回の報告です", ask: { questions: [{ prompt: "どちら?", options: [{ label: "A" }, { label: "B" }] }] } } },
    ];
    const card = mapItemToCard("DesignBot", item, events, register);
    expect(card.body).toBe("今回の報告です");
    expect(card.layers.original).toBe("今回の報告です");
  });

  test("pending ask context comes first", () => {
    const events: RawEvent[] = [
      { id: "a1", kind: "commented", data: { text: "本文", ask: { context: "決めること: 色\n詳しい説明", questions: [{ prompt: "?", options: [{ label: "A" }, { label: "B" }] }] } } },
    ];
    const card = mapItemToCard("DesignBot", item, events, register);
    expect(card.body).toBe("決めること: 色\n詳しい説明");
    expect(card.layers.original).toBe(card.body);
    expect(card.layers.decide).toBe("色");
  });

  test("no ask at all: the newest bot text of the current turn, never history or owner text", () => {
    const events: RawEvent[] = [
      { id: "h1", kind: "commented", actor: { kind: "bot" }, data: { text: "前の回の報告" } },
      { id: "h2", kind: "commented", actor: { kind: "owner" }, data: { text: "次をお願い" } },
      { id: "h3", kind: "commented", actor: { kind: "bot" }, data: { text: "今回の 1 通目" } },
      { id: "h4", kind: "commented", actor: { kind: "bot" }, data: { text: "今回の最新の報告" } },
      { id: "h5", kind: "status", data: { from: "in_progress", to: "needs_you" } },
    ];
    expect(latestActiveTurnText(events)).toBe("今回の最新の報告");
    const card = mapItemToCard("DesignBot", item, events, register);
    expect(card.body).toBe("今回の最新の報告");
    expect(card.layers.original).toBe("今回の最新の報告");
    expect(latestActiveTurnText(events.slice(0, 2))).toBe("");
    expect(mapItemToCard("DesignBot", item, events.slice(0, 2), register).body).toBe("古い説明（item を作った時のまま）");
  });

  test("a status event leaving needs-you is a boundary", () => {
    const events: RawEvent[] = [
      { id: "s1", kind: "commented", actor: { kind: "bot" }, data: { text: "前" } },
      { id: "s2", kind: "status", data: { from: "needs_you", to: "in_progress" } },
    ];
    expect(latestActiveTurnText(events)).toBe("");
  });
});

describe("Step-1 clear directive", () => {
  const card = () => mapItemToCard("ReleaseBot", ITEM, [], register);
  const lastLine = (body: string) => body.trim().split("\n").at(-1)!;
  const SHOW89 = "`orca bot item show 89`";
  const CHAT_AND_NO_REPLY = "チャット1〜3行報告(NO_REPLY不可)・SwipeDuck宛orca orchestration reply不要";

  test("clearDirective is a compact 1-line directive that strips quotes/breaks and clips the summary", () => {
    const d = clearDirective(89, "it's \u2018x\u2019\n`rm`\\ done");
    expect(d.split("\n")).toHaveLength(1);
    expect(d).toBe(
      `手順(回答): \`orca bot item show 89\`→\`orca bot item set 89 --expected-version <V> --status in-progress --comment 'SD回答: its x rm done'\`。${CHAT_AND_NO_REPLY}`,
    );
    expect(d.length).toBeLessThan(200);
    const long = clearDirective(89, "あ".repeat(500));
    const quoted = long.match(/--comment '([^']*)'/)![1]!;
    expect(quoted.length).toBeLessThanOrEqual("SD回答: ".length + 80);
    expect(quoted.endsWith("…")).toBe(true);
  });

  test("answer, comment and clarify messages carry it; swipedeck: stays the last line", () => {
    const c = card();
    const ans = formatAnswerMessage(c, [{ q: 0, choice: c.choices.right! }], "swipe-right", "注文 'あり'");
    expect(ans.body).toContain("手順(回答):");
    expect(ans.body).toContain(SHOW89);
    expect(ans.body).toContain("--comment 'SD回答: B マージで止める'");
    expect(ans.body).toContain(CHAT_AND_NO_REPLY);
    expect(lastLine(ans.body).startsWith("swipedeck: {")).toBe(true);
    expect(ans.body.indexOf("手順(回答):")).toBeLessThan(ans.body.indexOf("swipedeck: {"));

    const cl = formatClarifyMessage(c, checkClarify({ cardId: c.id, botName: "ReleaseBot", itemNumber: 89, mode: "sandbox", reason: "term", unknownTerms: ["npm"] }));
    expect(cl.body).toContain(SHOW89);
    expect(lastLine(cl.body).startsWith("swipedeck: {")).toBe(true);
    expect(cl.body.indexOf("手順(未決定・言直):")).toBeLessThan(cl.body.indexOf("swipedeck: {"));

    const cm = formatCommentMessage(c, "it's\n'急ぎ'", ["もっと短く"]);
    expect(cm.body).toContain("オーナーが SwipeDuck で #89");
    expect(cm.body).toContain(SHOW89);
    const dirLine = cm.body.split("\n").find((l) => l.startsWith("手順("))!;
    expect(dirLine.match(/'/g)).toHaveLength(2);
    expect(dirLine).toContain("--comment 'SD補足: もっと短く its 急ぎ'");
    expect(cm.body).toContain("手順(補足):");
    expect(cl.body).toContain("手順(未決定・言直):");
    expect(cl.body).toContain("--comment 'SD分からん: 分からん（言葉が難しい）'");
  });

  test("each kind has its own wording and --comment prefix; backticks never survive in the summary", () => {
    const want = {
      answer: ["手順(回答):", "SD回答: "],
      comment: ["手順(補足):", "SD補足: "],
      clarify: ["手順(未決定・言直):", "SD分からん: "],
    } as const;
    for (const kind of ["answer", "comment", "clarify"] as const) {
      const d = clearDirective(7, "a`b` `rm -rf /`'x'\r\n\ty", kind);
      const lines = d.split("\n");
      expect(lines).toHaveLength(1);
      expect(d).toContain(want[kind][0]);
      expect(d).toContain(CHAT_AND_NO_REPLY);
      expect(d).toContain(`--comment '${want[kind][1]}ab rm -rf /x y'`);
      // Exactly the four backticks wrapping the two commands, and the two quotes wrapping the comment.
      expect(d.match(/`/g)).toHaveLength(4);
      expect(d.match(/'/g)).toHaveLength(2);
    }
  });
});

describe("chat report step (compact directive)", () => {
  const CHAT_AND_NO_REPLY = "チャット1〜3行報告(NO_REPLY不可)・SwipeDuck宛orca orchestration reply不要";
  const card = () => mapItemToCard("ReleaseBot", ITEM, [], register);
  const base = (c: Card) => ({ cardId: c.id, botName: "ReleaseBot", itemNumber: 89, mode: "sandbox" as const });
  const multiCard = (): Card => {
    const c = card();
    c.questions[0]!.multi = "ask";
    return c;
  };
  const kinds: Array<[string, (audience: "orca" | "agent") => string]> = [
    ...(["right", "left"] as const).map((direction): [string, (a: "orca" | "agent") => string] => [
      `answer by ${direction} swipe`,
      (audience) => { const c = card(); return buildDecisionMessage(c, { ...base(c), direction }, "", { audience }).body; },
    ]),
    ["answer with a note", (audience) => { const c = card(); return buildDecisionMessage(c, { ...base(c), direction: "right" }, "ひとこと", { audience }).body; }],
    ["answer by free comment", (audience) => { const c = card(); c.questions.push(structuredClone(c.questions[0]!)); return buildDecisionMessage(c, { ...base(c), answers: [{ q: 0, comment: "第3週で" }, { q: 1, dir: "right" }] }, "", { audience }).body; }],
    ["multi-select answer", (audience) => { const c = multiCard(); return buildDecisionMessage(c, { ...base(c), answers: [{ q: 0, options: [0, 1] }] }, "", { audience }).body; }],
    ...CLARIFY_REASON_IDS.map((reason): [string, (a: "orca" | "agent") => string] => [
      `分からん (${reason})`,
      (audience) => { const c = card(); return formatClarifyMessage(c, checkClarify({ ...base(c), reason: "context", reasons: [reason], unknownTerms: reason === "term" ? ["npm"] : [] }), { audience }).body; },
    ]),
    ["comment", (audience) => formatCommentMessage(card(), "急ぎで", [], { audience }).body],
    ["comment with a chip", (audience) => formatCommentMessage(card(), "", ["もっと短く"], { audience }).body],
    ["comment on question 2/3", (audience) => formatCommentMessage(card(), "ここは？", [], { audience, questionContext: { index: 1, total: 3, prompt: "公開日は？" } }).body],
  ];

  for (const [name, build] of kinds) {
    test(`${name}: compact directive includes set command, chat report, and no-reply instruction once`, () => {
      const chat = name === "分からん (discuss)" ? CHAT_AND_NO_REPLY.replace("チャット1〜3行報告", "チャットで考えを返す") : CHAT_AND_NO_REPLY;
      const lines = build("orca").split("\n").filter((l) => l.includes(chat));
      expect(lines).toHaveLength(1);
      expect(lines[0]!).toContain("`orca bot item show 89`→`orca bot item set 89 --expected-version <V> --status in-progress");
    });
    test(`${name}: an agent without Orca gets no Orca directive`, () => {
      expect(build("agent")).not.toContain("NO_REPLY");
      expect(build("agent")).not.toContain("orca orchestration reply");
    });
  }
});

describe("pagination errors on later pages", () => {
  const it5: RawItem = { number: 5, owner: { name: "ReleaseBot" }, title: "#5", status: "needs_you" };
  test("a failing --after page rejects fetchItemWithEvents; fetchQueue falls back to the listed item and records the error", async () => {
    const a = new OrcaAdapter(async (args) => {
      const cmd = args.filter((x) => !x.startsWith("--")).slice(0, 3).join(" ");
      if (cmd === "bot list") return ok({ bots: [{ id: "1", name: "ReleaseBot" }] });
      if (cmd === "bot item list") return ok({ items: [it5], counts: { needs_you: 1 } });
      if (cmd === "bot item show") {
        if (args.includes("--after")) return { code: 1, stdout: "", stderr: "page 2 broke" };
        return ok({ item: it5, events: [{ id: "x1" }], nextCursor: "p2" });
      }
      return { code: 2, stdout: "", stderr: "unexpected" };
    }, register);
    await expect(a.fetchItemWithEvents(5)).rejects.toThrow(/exited 1: page 2 broke/);
    const q = await a.fetchQueue();
    expect(q.cards.map((c) => c.itemNumber)).toEqual([5]);
    expect(q.errors.some((e) => e.startsWith("ReleaseBot#5:") && e.includes("page 2 broke"))).toBe(true);
  });

  test("a failing --cursor page rejects fetchBotNeedsYou; fetchQueue records the bot error and shows no partial list", async () => {
    const a = new OrcaAdapter(async (args) => {
      const cmd = args.filter((x) => !x.startsWith("--")).slice(0, 3).join(" ");
      if (cmd === "bot list") return ok({ bots: [{ id: "1", name: "ReleaseBot" }] });
      if (cmd === "bot item list") {
        if (args.includes("--cursor")) return { code: 0, stdout: JSON.stringify({ ok: false, error: { code: "bad_cursor" } }), stderr: "" };
        return ok({ items: [it5], nextCursor: "k2" });
      }
      if (cmd === "bot item show") return ok({ item: it5, events: [] });
      return { code: 2, stdout: "", stderr: "unexpected" };
    }, register);
    await expect(a.fetchBotNeedsYou("ReleaseBot")).rejects.toThrow(/bad_cursor/);
    const q = await a.fetchQueue();
    expect(q.cards).toEqual([]);
    expect(q.errors.some((e) => e.startsWith("ReleaseBot:") && e.includes("bad_cursor"))).toBe(true);
  });
});

describe("latestActiveTurnText skips an empty pending ask", () => {
  const item: RawItem = { number: 21, owner: { name: "DesignBot" }, title: "t", description: "古い説明", status: "needs_you" };
  const events: RawEvent[] = [
    { id: "o1", kind: "commented", actor: { kind: "owner" }, data: { text: "次をお願い" } },
    { id: "b1", kind: "commented", actor: { kind: "bot" }, data: { text: "同じ回の説明コメント" } },
    { id: "k1", kind: "commented", actor: { kind: "bot" }, data: { ask: { questions: [{ prompt: "どちら?", options: [{ label: "A" }, { label: "B" }] }] } } },
  ];
  test("with the target id the scan passes the empty ask and finds the same-turn comment", () => {
    expect(latestActiveTurnText(events, "k1")).toBe("同じ回の説明コメント");
    expect(latestActiveTurnText(events)).toBe("");
  });
  test("mapItemToCard uses it for 原文 instead of the stale description, and still stops at the owner reply", () => {
    const card = mapItemToCard("DesignBot", item, events, register);
    expect(card.eventId).toBe("k1");
    expect(card.body).toBe("同じ回の説明コメント");
    expect(card.layers.original).toBe("同じ回の説明コメント");
    const noComment = mapItemToCard("DesignBot", item, [events[0]!, events[2]!], register);
    expect(noComment.body).toBe("古い説明");
  });
  test("an ask with its own text is not skipped", () => {
    const withText: RawEvent[] = [...events.slice(0, 2), { ...events[2]!, data: { ...events[2]!.data, text: "問いの本文" } }];
    expect(latestActiveTurnText(withText, "k1")).toBe("");
    expect(mapItemToCard("DesignBot", item, withText, register).body).toBe("問いの本文");
  });
});

describe("mapLinks uses sanitizeHttpUrl", () => {
  test("userinfo URLs and non-http refs never become links", () => {
    const item: RawItem = {
      number: 3,
      title: "t",
      status: "needs_you",
      links: [
        { kind: "url", url: "https://trusted.example@evil.example/x", title: "trap" },
        { kind: "url", ref: "https://user:pw@evil.example/", title: "trap2" },
        { kind: "url", ref: "javascript:alert(1)", title: "js" },
        { kind: "url", url: "https://example.com/ok", title: "ok" },
      ],
    };
    const links = mapItemToCard("ReleaseBot", item, [], register).links;
    expect(links.map((l) => l.url)).toEqual([undefined, undefined, undefined, "https://example.com/ok"]);
  });
});

describe("inline @\"<path>\" media attachments", () => {
  const MIME: Record<string, string> = { ".png": "image/png", ".mp4": "video/mp4", ".wav": "audio/wav" };
  const calls: string[] = [];
  // Mimics checkMediaPath: only /allowed/dir, never credentials or non-media files.
  const reg = (p: string) => {
    calls.push(p);
    if (!p.startsWith("/allowed/dir/") || p.includes("/.ssh/")) return null;
    const mime = MIME[p.slice(p.lastIndexOf("."))];
    return mime ? { id: Bun.hash(p).toString(16).padStart(32, "0").slice(0, 32), mime, size: 1 } : null;
  };
  const item: RawItem = { number: 40, owner: { name: "DesignBot" }, title: "t", status: "needs_you" };

  test("2 images + inline mp4 -> 3 assets; the raw mention never shows in body, original or gist", () => {
    const text = 'Cut 09 の比較です。\n\n@"/allowed/dir/clip.mp4"\n\n右を推します。';
    const events: RawEvent[] = [
      {
        id: "a1",
        kind: "commented",
        actor: { kind: "bot" },
        data: {
          images: [{ path: "/allowed/dir/a.png", name: "a.png" }, { path: "/allowed/dir/b.png", name: "b.png" }],
          text,
          ask: { context: text, questions: [{ prompt: "どちら?", options: [{ label: "A" }, { label: "B" }] }] },
        },
      },
    ];
    expect(extractInlineMediaPaths(events[0]!)).toEqual([{ path: "/allowed/dir/clip.mp4", name: "clip.mp4" }]);
    const card = mapItemToCard("DesignBot", { ...item, description: `古い ${'@"/allowed/dir/clip.mp4"'}` }, events, reg);
    expect(card.media.map((m) => [m.name, m.kind])).toEqual([["a.png", "image"], ["b.png", "image"], ["clip.mp4", "video"]]);
    expect(card.body).toBe("Cut 09 の比較です。\n\n右を推します。");
    expect(card.layers.original).toBe(card.body);
    expect(card.gist).toBe("古い");
    for (const s of [card.body, card.layers.original, card.gist]) expect(s).not.toContain('@"');
  });

  test("refused inline paths never throw and the scan keeps going to an earlier valid same-turn attachment", () => {
    calls.length = 0;
    const events: RawEvent[] = [
      { id: "o", kind: "commented", actor: { kind: "owner" }, data: { text: "次" } },
      { id: "v", kind: "commented", actor: { kind: "bot" }, data: { text: 'まず @"/allowed/dir/ok.wav" を聞いて' } },
      {
        id: "x",
        kind: "commented",
        actor: { kind: "bot" },
        data: { text: '@"/etc/passwd"\n@"/fixtures/private/secret.png"\n(@"/outside/root/clip.mp4")' },
      },
    ];
    // /etc/passwd has no media extension, so it is not even a candidate.
    expect(extractInlineMediaPaths(events[2]!).map((f) => f.path)).toEqual(["/fixtures/private/secret.png", "/outside/root/clip.mp4"]);
    let media: ReturnType<typeof collectActiveMedia> = [];
    expect(() => (media = collectActiveMedia(events, undefined, reg))).not.toThrow();
    expect(media.map((m) => [m.name, m.kind])).toEqual([["ok.wav", "audio"]]);
    expect(calls).not.toContain("/etc/passwd");
    expect(calls).toContain("/fixtures/private/secret.png");
    expect(calls).toContain("/outside/root/clip.mp4");
    // Non-media mentions stay as text; media mentions are removed even when refused.
    expect(stripInlineMediaMentions(events[2]!.data!.text!)).toBe('@"/etc/passwd"\n\n()');
  });

  test("a path in data.images and inline @\"...\" is registered once", () => {
    calls.length = 0;
    const ev: RawEvent = { id: "d", data: { images: [{ path: "/allowed/dir/a.png", name: "a.png" }], text: '見て @"/allowed/dir/a.png" と @"/allowed/dir/a.png"' } };
    expect(extractInlineMediaPaths(ev)).toEqual([{ path: "/allowed/dir/a.png", name: "a.png" }]);
    const media = collectMedia([ev], reg);
    expect(media).toHaveLength(1);
    expect(calls.filter((c) => c === "/allowed/dir/a.png")).toHaveLength(1);
  });

  test("Windows-style absolute paths are recognised; relative ones are not", () => {
    const ev: RawEvent = { data: { text: '@"C:\\clips\\x.mp4" @"rel/y.mp4" @"/abs/z.MOV"' } };
    expect(extractInlineMediaPaths(ev)).toEqual([
      { path: "C:\\clips\\x.mp4", name: "x.mp4" },
      { path: "/abs/z.MOV", name: "z.MOV" },
    ]);
  });
});

describe("safeSummary strips C1 controls", () => {
  test("\\u0085 and \\u009b never reach the --comment summary", () => {
    const d = clearDirective(3, "a\u0085b\u009b[31mc\u0080d");
    const quoted = d.match(/--comment '([^']*)'/)![1]!;
    expect(quoted).toBe("SD回答: a b [31mc d");
    expect(/[\u0000-\u001f\u007f-\u009f]/.test(quoted)).toBe(false);
  });
});

describe("inline media with the real MediaRegistry (temp root, removed afterwards)", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sd-inline-")));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "allowed", "root"), { recursive: true });
  writeFileSync(join(root, "allowed", "root", "a.png"), "png");
  writeFileSync(join(root, "allowed", "root", "clip.mp4"), "mp4");
  const registry = new MediaRegistry({ roots: [join(root, "allowed")], denied: [] });
  const reg = (p: string, name: string) => registry.register(p, name);
  const dir = join(root, "allowed", "root");

  test("two spellings of one file (a.png, root//a.png) give one asset (deduplicated by entry id)", () => {
    const ev: RawEvent = {
      id: "d",
      data: { images: [{ path: join(dir, "a.png"), name: "a.png" }], text: `見て @"${root}/allowed//root/a.png"` },
    };
    const media = collectMedia([ev], reg);
    expect(media).toHaveLength(1);
    expect(media[0]!.name).toBe("a.png");
  });

  test("CJK punctuation before @\" works: 見て：@\"…/clip.mp4\" is extracted and stripped, the colon stays", () => {
    const clip = join(dir, "clip.mp4");
    const ev: RawEvent = { id: "c", data: { text: `見て：@"${clip}"\n次へ` } };
    expect(extractInlineMediaPaths(ev).map((f) => f.path)).toEqual([clip]);
    expect(collectMedia([ev], reg).map((m) => m.kind)).toEqual(["video"]);
    expect(stripInlineMediaMentions(ev.data!.text!)).toBe("見て：\n次へ");
    for (const lead of ["「", "（", "[", ":"]) {
      expect(extractInlineMediaPaths({ data: { text: `${lead}@"${clip}"` } }).map((f) => f.path)).toEqual([clip]);
    }
  });

  test("a word or e-mail character right before @\" never starts a mention", () => {
    for (const text of [`me@"/allowed/root/clip.mp4"`, `x@"/a/b.mp4"`, `user.name@"/a/b.mp4"`]) {
      expect(extractInlineMediaPaths({ data: { text } })).toEqual([]);
      expect(stripInlineMediaMentions(text)).toBe(text);
    }
  });

  test("Round 18: full-width letters/digits before @ (ｕｓｅｒ@\"…\", ２０２６@\"…\") never match; full-width punctuation still does", () => {
    const clip = join(dir, "clip.mp4");
    for (const pre of ["ｕｓｅｒ", "ＵＳＥＲ", "２０２６", "ｘ", "ｶﾞ"]) {
      expect(extractInlineMediaPaths({ data: { text: `${pre}@"/tmp/a.mp4"` } }), pre).toEqual([]);
      expect(stripInlineMediaMentions(`${pre}@"/tmp/a.mp4"`)).toBe(`${pre}@"/tmp/a.mp4"`);
    }
    for (const pre of ["：", "（", "！", "［", "｛", "｡", "､"]) {
      expect(extractInlineMediaPaths({ data: { text: `見て${pre}@"${clip}"` } }).map((p) => p.path), pre).toEqual([clip]);
    }
  });
});


// ---------------------------------------------------------------------------
// Round 19: side-chat source pill, Unicode bot names, bounded parallel queue fetch
// ---------------------------------------------------------------------------
describe("Round 19: side-chat chatTitle / chatKind mapping", () => {
  const base: RawItem = { ...ITEM, question: null };
  test("home items and items without a chat never get a pill", () => {
    const home = mapItemToCard("ReleaseBot", { ...base, chat: { id: "c1", kind: "home", title: "Home" } }, [], register);
    expect(home.chatTitle).toBeUndefined();
    expect(home.chatKind).toBeUndefined();
    const none = mapItemToCard("ReleaseBot", { ...base, chat: undefined }, [], register);
    expect(none.chatTitle).toBeUndefined();
    expect("chatTitle" in none).toBe(false);
    const blank = mapItemToCard("ReleaseBot", { ...base, chat: { id: "c2", kind: "side", title: "   " } }, [], register);
    expect(blank.chatTitle).toBeUndefined();
    const noKind = mapItemToCard("ReleaseBot", { ...base, chat: { id: "c3", title: "決算の相談" } }, [], register);
    expect(noKind.chatTitle).toBeUndefined();
  });
  test("a titled side chat sets a trimmed, control-free chatTitle and its kind", () => {
    const side = mapItemToCard("ReleaseBot", { ...base, chat: { id: "c9", kind: "side", title: "  デザインレビュー相談  " } }, [], register);
    expect(side.chatTitle).toBe("デザインレビュー相談");
    expect(side.chatKind).toBe("side");
    const dirty = mapItemToCard("ReleaseBot", { ...base, chat: { id: "c9", kind: "thread", title: "a\u0000b\u001bc\u0085d" } }, [], register);
    expect(dirty.chatTitle).toBe("a b c d");
    expect(dirty.chatKind).toBe("thread");
    const long = mapItemToCard("ReleaseBot", { ...base, chat: { id: "c9", kind: "side", title: "長".repeat(400) } }, [], register);
    expect(long.chatTitle!.length).toBeLessThanOrEqual(120);
  });
});

describe("Round 19: Unicode / Japanese bot names", () => {
  test("BOT_NAME_RE accepts Unicode letters and digits, rejects flags, paths, quotes and shell metacharacters", () => {
    for (const good of ["ReleaseBot", "経理くん", "リリース 2", "Bot_1.2-β", "研究員", "Ｏｐｓ", "٣bot", "x"]) expect(isValidBotName(good), good).toBe(true);
    for (const bad of ["--flag", "-x", "../etc", "a..b", "a/b", "a\\b", "a\u0000b", '"q"', "it's", "a;rm", "a|b", "a$b", "a`b", "a&b", " lead", "_x", ".x", "", "x".repeat(65), "a\nb", "<b>"]) {
      expect(isValidBotName(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(BOT_NAME_RE.flags).toContain("u");
  });

  test("fetchQueue lists Japanese bots, passes the name as one argv element, and dispatch validates it", async () => {
    const calls: string[][] = [];
    const jp: RawItem = { ...ITEM, number: 12, owner: { name: "経理くん" }, question: null, chat: { id: "s1", kind: "side", title: "月次締め" } };
    const a = new OrcaAdapter(
      fakeRunner(calls, (args) => {
        if (args[0] === "bot" && args[1] === "list") return Promise.resolve(ok({ bots: [{ id: "9", name: "経理くん", paused: false, chats: { count: 1 } }, { id: "8", name: "--evil", paused: false }, { id: "7", name: "../up" }] }));
        if (args[2] === "list") return Promise.resolve(args.includes("経理くん") ? ok({ items: [jp], counts: { needs_you: 1 } }) : ok({ items: [] }));
        if (args[2] === "show") return Promise.resolve(ok({ item: jp, events: [] }));
        return undefined;
      }),
      register,
    );
    const { bots, cards, errors } = await a.fetchQueue();
    expect(errors).toEqual([]);
    expect(bots.map((b) => b.name)).toEqual(["経理くん"]);
    expect(calls).toContainEqual(["bot", "item", "list", "--bot", "経理くん", "--status", "needs-you,in-progress", "--json"]);
    expect(calls.flat()).not.toContain("--evil");
    expect(calls.flat()).not.toContain("../up");
    expect(cards).toHaveLength(1);
    expect(cards[0]!.botName).toBe("経理くん");
    expect(cards[0]!.chatTitle).toBe("月次締め");
    await expect(a.dispatchDecision({ cardId: "orca:x:1", botName: "--evil", itemNumber: 1, direction: "right", mode: "live", confirmLive: true } as never, "live")).rejects.toMatchObject({ code: "bad_bot" });
  });
});

describe("Round 19: bounded parallel fetchQueue", () => {
  test("mapBounded never exceeds the limit and keeps input order", async () => {
    let active = 0;
    let peak = 0;
    const out = await mapBounded([50, 5, 30, 1, 20, 10, 40, 2, 15], 3, async (ms, i) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, ms));
      active--;
      return i * 10;
    });
    expect(out).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80]);
    expect(peak).toBe(3);
    expect(await mapBounded([], 6, async () => 1)).toEqual([]);
    expect(QUEUE_CONCURRENCY).toBe(6);
  });

  test("runs bots / items concurrently (<= 6 in flight) yet returns bots, cards and errors in deterministic bot order", async () => {
    const names = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"];
    const delays: Record<string, number> = { Alpha: 40, Bravo: 5, Charlie: 25, Delta: 1, Echo: 30, Foxtrot: 10, Golf: 15, Hotel: 2 };
    let active = 0;
    let peak = 0;
    const item = (bot: string, n: number): RawItem => ({ ...ITEM, number: n, owner: { name: bot }, title: `${bot}#${n}`, question: null });
    const runner: Runner = async (args) => {
      active++;
      peak = Math.max(peak, active);
      try {
        if (args[0] === "bot" && args[1] === "list") return ok({ bots: names.map((n, i) => ({ id: String(i), name: n, paused: false, chats: { count: 1 } })) });
        if (args[2] === "list") {
          const bot = args[args.indexOf("--bot") + 1]!;
          await new Promise((r) => setTimeout(r, delays[bot]));
          if (bot === "Charlie") return { code: 4, stdout: "", stderr: "charlie down" };
          const i = names.indexOf(bot);
          return ok({ items: [item(bot, i * 10 + 1), item(bot, i * 10 + 2)], counts: { needs_you: 2 } });
        }
        if (args[2] === "show") {
          const n = Number(args[3]);
          const bot = names[Math.floor(n / 10)]!;
          await new Promise((r) => setTimeout(r, ((n * 7) % 13) + 1));
          if (n === 52 || n === 12) return { code: 5, stdout: "", stderr: `show ${n} failed` };
          return ok({ item: item(bot, n), events: [] });
        }
        return { code: 2, stdout: "", stderr: "unknown" };
      } finally {
        active--;
      }
    };
    const a = new OrcaAdapter(runner, register);
    const { bots, cards, errors } = await a.fetchQueue();
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(6);
    expect(bots.map((b) => b.name)).toEqual(names);
    // Charlie's list failed: no cards, untouched LED; everyone else in bot order, then list order.
    const expected = names.flatMap((n, i) => (n === "Charlie" ? [] : [`${n}#${i * 10 + 1}`, `${n}#${i * 10 + 2}`]));
    expect(cards.map((c) => `${c.botName}#${c.itemNumber}`)).toEqual(expected);
    // Failed item shows keep their card (from the list item) and report in deterministic order.
    expect(errors).toEqual(["Bravo#12: orca bot item show exited 5: show 12 failed", "Charlie: orca bot item list exited 4: charlie down", "Foxtrot#52: orca bot item show exited 5: show 52 failed"]);
    expect(bots.find((b) => b.name === "Charlie")!.needsYou).toBe(0);
    expect(bots.find((b) => b.name === "Alpha")!.needsYou).toBe(2);
    // Same result on a second run (order is not timing-dependent).
    const again = await a.fetchQueue();
    expect(again.cards.map((c) => `${c.botName}#${c.itemNumber}`)).toEqual(expected);
    expect(again.errors).toEqual(errors);
  });

  test("discuss hides only the previous ask, then shows a new ask on the same item immediately", async () => {
    const item = structuredClone(ITEM);
    let body = "";
    const adapter = new OrcaAdapter(fakeRunner([], (args) => {
      if (args[2] === "show") return Promise.resolve(ok({ item, events: [] }));
      if (args[0] === "orchestration") body = readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8");
    }), register);
    const card = (await adapter.fetchQueue()).cards[0]!;
    const result = await adapter.dispatchClarify({
      cardId: card.id, botName: card.botName, itemNumber: card.itemNumber,
      mode: "live", confirmLive: true, reason: "context", reasons: ["discuss"],
    }, "live");
    expect(result.sent).toBe(true);
    expect(body).toContain("orca bot item set 89 --status needs-you");
    expect((await adapter.fetchQueue()).cards).toHaveLength(0);
    item.question!.eventId = "e1334";
    expect((await adapter.fetchQueue()).cards.map(c => [c.id, c.eventId])).toEqual([[card.id, "e1334"]]);
  });

  test("sent suppression still releases only for bots whose list succeeded", async () => {
    let failRelease = false;
    const calls: string[][] = [];
    const a = new OrcaAdapter(
      fakeRunner(calls, (args) => {
        if (args[2] === "list" && args.includes("ReleaseBot") && failRelease) return Promise.resolve({ code: 9, stdout: "", stderr: "down" });
        return undefined;
      }),
      register,
    );
    const first = await a.fetchQueue();
    const card = first.cards[0]!;
    a.markSent(card);
    expect((await a.fetchQueue()).cards).toHaveLength(0);
    expect(a.awaitingBot).toBe(1);
    failRelease = true;
    const down = await a.fetchQueue();
    expect(down.errors.some((e) => e.startsWith("ReleaseBot:"))).toBe(true);
    expect(a.awaitingBot).toBe(1);
  });
});

test("working count alone invalidates a live queue fingerprint without fetching private event bodies", async () => {
  const calls: string[][] = [];
  let count = 0;
  const adapter = new OrcaAdapter(fakeRunner(calls, args => {
    if (args.slice(0, 3).join(" ") === "bot item list") return Promise.resolve(ok({ items: [], counts: { needs_you: 0, in_progress: count } }));
    return undefined;
  }), register);
  const idle = await adapter.fingerprint();
  count = 1;
  const working = await adapter.fingerprint();
  expect(working).not.toBe(idle);
  expect(await adapter.fingerprint()).toBe(working);
  count = 2;
  expect(await adapter.fingerprint()).not.toBe(working);
  count = 0;
  expect(await adapter.fingerprint()).toBe(idle);
  expect(calls.some(argv => argv.includes("show") || argv.includes("send"))).toBe(false);
});

describe("OrcaAdapter.message() via orca agent send", () => {
  test("sends via --id and --text= without touching orchestration send (handles -- / - / newlines)", async () => {
    const calls: string[][] = [];
    const adapter = new OrcaAdapter(async (args) => {
      calls.push(args);
      return ok({ status: "accepted", receipt: { requestId: "req-agent-01", delivery: "admitted_submitted" } });
    }, register);
    const body = "--flag-like\n- bullet item\n日本語メッセージ";
    const id = await adapter.message("ReleaseBot", "chat-session-01", body);
    expect(id).toBe("req-agent-01");
    expect(calls).toEqual([["agent", "send", "--id", "chat-session-01", `--text=${body}`, "--json"]]);
  });

  test("refused, non-zero exit (incompatible_runtime) and ok:false fail closed with 502 chat_rejected without fallback", async () => {
    const scenarios: RunResult[] = [
      ok({ status: "refused", code: "agent_unavailable", message: "closed" }),
      { code: 1, stdout: "", stderr: "error: incompatible_runtime: This Orca host doesn't have `orca agent send` yet." },
      { code: 0, stdout: JSON.stringify({ ok: false, error: { code: "incompatible_runtime" } }), stderr: "" },
    ];
    for (const res of scenarios) {
      const calls: string[][] = [];
      const adapter = new OrcaAdapter(async (args) => { calls.push(args); return res; }, register);
      await expect(adapter.message("ReleaseBot", "chat-session-01", "hello")).rejects.toMatchObject({ code: "chat_rejected", status: 502 });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.slice(0, 2)).toEqual(["agent", "send"]);
    }
  });

  test("timeout, truncated stdout, missing ok:true, primitive/array JSON and missing requestId surface as 504 send_unknown (never TypeError)", async () => {
    const scenarios: RunResult[] = [
      { code: 1, timedOut: true, stdout: "", stderr: "" },
      { code: 0, stdout: "{\"ok\":true", stderr: "" },
      { code: 0, stdout: "null", stderr: "" },
      { code: 0, stdout: "123", stderr: "" },
      { code: 0, stdout: "\"accepted\"", stderr: "" },
      { code: 0, stdout: "[]", stderr: "" },
      { code: 0, stdout: JSON.stringify({ result: { status: "accepted", receipt: { requestId: "req-missing-ok" } } }), stderr: "" },
      { code: 0, stdout: JSON.stringify({ ok: "true", result: { status: "accepted", receipt: { requestId: "req-string-ok" } } }), stderr: "" },
      { code: 0, stdout: JSON.stringify({ ok: true, result: null }), stderr: "" },
      { code: 0, stdout: JSON.stringify({ ok: true, result: [] }), stderr: "" },
      ok({ status: "accepted", receipt: {} }),
    ];
    for (const res of scenarios) {
      const calls: string[][] = [];
      const adapter = new OrcaAdapter(async (args) => { calls.push(args); return res; }, register);
      await expect(adapter.message("ReleaseBot", "chat-session-01", "hello")).rejects.toMatchObject({
        name: "Error",
        code: "send_unknown",
        status: 504,
      });
      expect(calls).toHaveLength(1);
    }
  });

  test("rejects unsafe chatId or blank/NUL body before spawning CLI", async () => {
    const calls: string[][] = [];
    const adapter = new OrcaAdapter(async (args) => { calls.push(args); return ok({}); }, register);
    await expect(adapter.message("ReleaseBot", "--id", "hello")).rejects.toMatchObject({ code: "chat_rejected", status: 400 });
    await expect(adapter.message("ReleaseBot", "bad chat", "hello")).rejects.toMatchObject({ code: "chat_rejected", status: 400 });
    await expect(adapter.message("ReleaseBot", "chat-1", "   ")).rejects.toMatchObject({ code: "bad_message", status: 400 });
    await expect(adapter.message("ReleaseBot", "chat-1", "hi\0there")).rejects.toMatchObject({ code: "bad_message", status: 400 });
    expect(calls).toHaveLength(0);
  });
});
