// Decision answers: tap rows (`more`), sequences in one message, 押さえて確定, and the 二重表示ガード.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { choiceForPick, needsHold, resolvePicks, viaFor } from "../../src/shared/answer";
import type { Card } from "../../src/shared/types";
import { buildDecisionMessage, mapItemToCard, OrcaAdapter, SENT_TTL_MS, type RawEvent, type RawItem, type Runner } from "../../src/server/orca-adapter";
import { buildSandboxDeck, RELEASE_93_V2 } from "../../src/server/sandbox-deck";
import design103 from "../../src/server/demo-asks/design-103.json";

const deck = buildSandboxDeck();
const byKey = (k: string): Card => structuredClone(deck.find((c) => c.id === `sandbox:${k}`)!);
/** release-93-v2 plus a 5th option, so option 5 lands in the tap rows (more[0]). */
const withFifth = (c: Card): Card => {
  c.questions[0]!.more.push({ kind: "reply", label: "5 つ目の案", recommended: false, replyIndex: 4 });
  return c;
};
const machine = (body: string) => JSON.parse(body.trim().split("\n").at(-1)!.replace(/^swipedeck: /, ""));

describe("needsHold / choiceForPick", () => {
  const rel = byKey("release-93-v2");
  test("only 戻せない with a reason needs a hold", () => {
    expect(needsHold(rel.choices.right)).toBe(true);
    expect(needsHold(rel.choices.left)).toBe(false);
    expect(needsHold(rel.choices.down)).toBe(false);
    expect(needsHold({ kind: "reply", label: "x", replyIndex: 0, plain: { reversible: "no" } })).toBe(false);
    expect(needsHold(null)).toBe(false);
  });
  test("picks point at swipe edges or tap rows of the given question", () => {
    expect(choiceForPick(rel, { q: 0, dir: "right" })!.label).toBe("今 0.2.0 を出す");
    expect(choiceForPick(rel, { q: 0, dir: "down" })!.label).toBe("ログイン不要の自動公開にする");
    expect(choiceForPick(rel, { q: 0, more: 0 })).toBeNull();
    expect(choiceForPick(withFifth(byKey("release-93-v2")), { q: 0, more: 0 })!.label).toBe("5 つ目の案");
    expect(choiceForPick(rel, { q: 3, dir: "right" })).toBeNull();
    const seq = byKey("design-103");
    expect(choiceForPick(seq, { q: 1, dir: "left" })!.label).toBe(seq.questions[1]!.choices.left!.label);
  });
  test("viaFor", () => {
    expect(viaFor([{ q: 0, dir: "left" }])).toBe("swipe-left");
    expect(viaFor([{ q: 0, more: 0 }])).toBe("tap");
    expect(viaFor([{ q: 0, dir: "right" }, { q: 1, more: 0 }])).toBe("sequence");
  });
});

describe("resolvePicks", () => {
  const rel = byKey("release-93-v2");
  const seq = byKey("editorial-100-seq");
  test("rejects bad shapes", () => {
    for (const bad of [[], {}, "x", [{ q: 0 }], [{ q: 0, dir: "right", more: 0 }], [{ q: -1, dir: "right" }], [{ q: 0, more: -1 }], [{ q: 0, more: 0.5 }], Array(9).fill({ q: 0, dir: "right" })]) {
      expect(resolvePicks(rel, bad).ok).toBe(false);
    }
    expect(resolvePicks(rel, [{ q: 0, dir: "diagonal" }])).toMatchObject({ ok: false, code: "bad_direction" });
  });
  test("walls (incl. down on <= 3 options), unknown rows and repeats are refused; down on 4 options resolves", () => {
    expect(resolvePicks(rel, [{ q: 0, dir: "down" }])).toMatchObject({ ok: true, answers: [{ q: 0, choice: { label: "ログイン不要の自動公開にする" } }] });
    const two = byKey("editorial-100");
    expect(resolvePicks(two, [{ q: 0, dir: "up" }])).toMatchObject({ ok: false, code: "wall" });
    expect(resolvePicks(two, [{ q: 0, dir: "down" }])).toMatchObject({ ok: false, code: "wall" });
    expect(resolvePicks(byKey("ops-14"), [{ q: 0, dir: "down" }])).toMatchObject({ ok: false, code: "wall" });
    expect(resolvePicks(rel, [{ q: 0, more: 5 }])).toMatchObject({ ok: false, code: "bad_answers" });
    expect(resolvePicks(seq, [{ q: 0, dir: "right" }, { q: 0, dir: "left" }, { q: 1, dir: "right" }, { q: 2, dir: "right" }])).toMatchObject({ ok: false });
  });
  test("a sequence must answer every question in one message", () => {
    expect(resolvePicks(seq, [{ q: 0, dir: "right" }])).toMatchObject({ ok: false, code: "incomplete" });
    const r = resolvePicks(seq, [{ q: 3, dir: "left" }, { q: 0, dir: "right" }, { q: 2, dir: "left" }, { q: 1, dir: "right" }]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.answers.map((a) => a.q)).toEqual([0, 1, 2, 3]);
  });
});

describe("buildDecisionMessage", () => {
  test("4th option by down swipe: 下スワイプ, via swipe-down, option index 3", () => {
    const rel = byKey("release-93-v2");
    const b = buildDecisionMessage(rel, { cardId: rel.id, botName: "ReleaseBot", itemNumber: 93, mode: "sandbox", direction: "down" }, "");
    expect(b.kind).toBe("send");
    expect(b.held).toBe(false);
    expect(b.body.split("\n")[0]).toBe(`${rel.questions[0]!.prompt} → ログイン不要の自動公開にする`);
    expect(b.body).toContain("（SWIPEDECK から · 下スワイプ）");
    expect(machine(b.body)).toMatchObject({ item: 93, ask: "sandbox-v2-93", via: "swipe-down", answers: [{ q: 0, option: 3, label: "ログイン不要の自動公開にする" }] });
  });
  test("an irreversible 4th option needs the hold on a down swipe too", () => {
    const rel = byKey("release-93-v2");
    rel.choices.down = { ...rel.choices.down!, plain: { reversible: "no", why: "公開すると取り消せない" } };
    const p = { cardId: rel.id, botName: "ReleaseBot", itemNumber: 93, mode: "sandbox" as const, direction: "down" as const };
    expect(() => buildDecisionMessage(rel, p, "")).toThrow(expect.objectContaining({ code: "hold_required" }));
    const b = buildDecisionMessage(rel, { ...p, confirmIrreversible: true }, "");
    expect(b.held).toBe(true);
    expect(b.body).toContain("下スワイプ・押さえて確定");
  });
  test("down on a <= 3-option card is a wall, never sent", () => {
    const two = byKey("editorial-100");
    expect(() => buildDecisionMessage(two, { cardId: two.id, botName: "EditorialBot", itemNumber: 100, mode: "sandbox", direction: "down" }, "")).toThrow(expect.objectContaining({ code: "wall" }));
  });
  test("5th option by tap: via tap, option index 4", () => {
    const rel = withFifth(byKey("release-93-v2"));
    const b = buildDecisionMessage(rel, { cardId: rel.id, botName: "ReleaseBot", itemNumber: 93, mode: "sandbox", answers: [{ q: 0, more: 0 }] }, "");
    expect(b.body.split("\n")[0]).toBe(`${rel.questions[0]!.prompt} → 5 つ目の案`);
    expect(b.body).toContain("行をタップ");
    expect(machine(b.body)).toMatchObject({ via: "tap", answers: [{ q: 0, option: 4, label: "5 つ目の案" }] });
  });
  test("sequence: one 問い → 答え line per question, answers array, note", () => {
    const seq = byKey("design-103");
    const b = buildDecisionMessage(seq, { cardId: seq.id, botName: "DesignBot", itemNumber: 103, mode: "sandbox", answers: [{ q: 0, dir: "right" }, { q: 1, dir: "left" }] }, "急ぎで");
    if (b.kind !== "send") throw new Error("expected send");
    const lines = b.body.trim().split("\n");
    expect(lines[0]).toBe(`${seq.questions[0]!.prompt} → ${seq.questions[0]!.choices.right!.label}`);
    expect(lines[1]).toBe(`${seq.questions[1]!.prompt} → ${seq.questions[1]!.choices.left!.label}`);
    expect(b.body).toContain("ひとこと: 急ぎで");
    expect(b.body).toContain("順番に 2 問＋ひとこと");
    const m = machine(b.body);
    expect(m).toMatchObject({ v: 1, item: 103, via: "sequence", note: "急ぎで" });
    expect(m.answers.map((a: { q: number; option: number }) => [a.q, a.option])).toEqual([
      [0, seq.questions[0]!.choices.right!.replyIndex],
      [1, seq.questions[1]!.choices.left!.replyIndex],
    ]);
  });
  test("an irreversible choice is refused without the hold, accepted with it", () => {
    const rel = byKey("release-93-v2");
    const p = { cardId: rel.id, botName: "ReleaseBot", itemNumber: 93, mode: "sandbox" as const, direction: "right" as const };
    expect(() => buildDecisionMessage(rel, p, "")).toThrow(expect.objectContaining({ code: "hold_required" }));
    const b = buildDecisionMessage(rel, { ...p, confirmIrreversible: true }, "");
    if (b.kind !== "send") throw new Error("expected send");
    expect(b.held).toBe(true);
    expect(b.body).toContain("右スワイプ・押さえて確定");
    // A reversible choice on the same red card needs no hold.
    expect(buildDecisionMessage(rel, { ...p, direction: "left" }, "").kind).toBe("send");
    expect(buildDecisionMessage(rel, { ...p, direction: "down" }, "").held).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// LIVE adapter: more / sequence / hold through the CLI, and the 二重表示ガード
// ---------------------------------------------------------------------------
const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });

interface World {
  items: Record<string, RawItem[]>;
  events: Record<number, RawEvent[]>;
  sends: Array<{ args: string[]; body: string }>;
}

function world(): World {
  const relItem: RawItem = { ...RELEASE_93_V2.item, owner: { name: "ReleaseBot" } };
  const p = design103 as { item: RawItem; events: RawEvent[] };
  return {
    items: { ReleaseBot: [relItem], DesignBot: [{ ...p.item, owner: { name: "DesignBot" } }] },
    events: { 93: structuredClone(RELEASE_93_V2.events), [Number(p.item.number)]: structuredClone(p.events) },
    sends: [],
  };
}

function runnerFor(w: World): Runner {
  return async (args) => {
    if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "ReleaseBot" }, { id: "2", name: "DesignBot" }] });
    if (args[2] === "list") {
      const items = w.items[args[args.indexOf("--bot") + 1]!] ?? [];
      return ok({ items, counts: { needs_you: items.length } });
    }
    if (args[2] === "show") {
      const n = Number(args[3]);
      const item = Object.values(w.items).flat().find((i) => i.number === n);
      return ok({ item, events: w.events[n] ?? [] });
    }
    if (args[0] === "orchestration") {
      w.sends.push({ args, body: readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8") });
      return { code: 0, stdout: "{}", stderr: "" };
    }
    return { code: 2, stdout: "", stderr: "unknown" };
  };
}

const live = { mode: "live" as const, confirmLive: true };

describe("OrcaAdapter LIVE answers", () => {
  test("4th option by down swipe goes all the way to orchestration send", async () => {
    const w = world();
    const a = new OrcaAdapter(runnerFor(w), () => null);
    await a.fetchQueue();
    const r = await a.dispatchDecision({ cardId: "orca:ReleaseBot:93", botName: "ReleaseBot", itemNumber: 93, direction: "down", note: "設定手順も教えて", ...live }, "live");
    expect(r.sent).toBe(true);
    expect(w.sends).toHaveLength(1);
    expect(w.sends[0]!.args.slice(0, 10)).toEqual(["orchestration", "send", "--from", "swipedeck", "--to", "bot:ReleaseBot", "--item", "93", "--type", "handoff"]);
    expect(machine(w.sends[0]!.body)).toMatchObject({ via: "swipe-down", answers: [{ q: 0, option: 3 }], note: "設定手順も教えて" });
    expect(w.sends[0]!.body).toContain("下スワイプ＋ひとこと");
  });
  test("irreversible without the hold never runs the CLI", async () => {
    const w = world();
    const a = new OrcaAdapter(runnerFor(w), () => null);
    await a.fetchQueue();
    await expect(a.dispatchDecision({ cardId: "orca:ReleaseBot:93", botName: "ReleaseBot", itemNumber: 93, direction: "right", ...live }, "live")).rejects.toMatchObject({ code: "hold_required" });
    expect(w.sends).toHaveLength(0);
    const r = await a.dispatchDecision({ cardId: "orca:ReleaseBot:93", botName: "ReleaseBot", itemNumber: 93, direction: "right", confirmIrreversible: true, ...live }, "live");
    expect(r.sent).toBe(true);
    expect(w.sends[0]!.body).toContain("押さえて確定");
  });
  test("a sequence is sent once with every answer; a partial one is refused", async () => {
    const w = world();
    const a = new OrcaAdapter(runnerFor(w), () => null);
    await a.fetchQueue();
    const base = { cardId: "orca:DesignBot:103", botName: "DesignBot", itemNumber: 103, ...live };
    await expect(a.dispatchDecision({ ...base, direction: "right" }, "live")).rejects.toMatchObject({ code: "incomplete" });
    await expect(a.dispatchDecision({ ...base, answers: [{ q: 0, dir: "right" }] }, "live")).rejects.toMatchObject({ code: "incomplete" });
    expect(w.sends).toHaveLength(0);
    const r = await a.dispatchDecision({ ...base, answers: [{ q: 0, dir: "right" }, { q: 1, dir: "right" }] }, "live");
    expect(r.sent).toBe(true);
    expect(w.sends).toHaveLength(1);
    const m = machine(w.sends[0]!.body);
    expect(m.via).toBe("sequence");
    expect(m.answers).toHaveLength(2);
  });
  test("bad answer shapes are refused before anything else (also in SANDBOX)", async () => {
    const a = new OrcaAdapter(runnerFor(world()), () => null);
    const base = { cardId: "orca:ReleaseBot:93", botName: "ReleaseBot", itemNumber: 93 };
    await expect(a.dispatchDecision({ ...base, answers: [{ q: 0 }], mode: "sandbox" }, "sandbox")).rejects.toMatchObject({ code: "bad_answers" });
    await expect(a.dispatchDecision({ ...base, answers: "x" as never, ...live }, "live")).rejects.toMatchObject({ code: "bad_answers" });
  });
});

describe("二重表示ガード", () => {
  async function setup(ttl = SENT_TTL_MS) {
    const w = world();
    let now = 1_000_000;
    const a = new OrcaAdapter(runnerFor(w), () => null, { now: () => now, sentTtlMs: ttl });
    await a.fetchQueue();
    await a.dispatchDecision({ cardId: "orca:ReleaseBot:93", botName: "ReleaseBot", itemNumber: 93, direction: "left", ...live }, "live");
    return { w, a, tick: (ms: number) => (now += ms) };
  }
  const ids = async (a: OrcaAdapter) => (await a.fetchQueue()).cards.map((c) => c.id);

  test("the answered ask is hidden on the next fetch while the bot has not moved it", async () => {
    const { a, tick } = await setup();
    const q = await a.fetchQueue();
    expect(q.cards.map((c) => c.id)).toEqual(["orca:DesignBot:103"]);
    expect(q.awaitingBot).toBe(1);
    tick(SENT_TTL_MS - 1);
    expect(await ids(a)).not.toContain("orca:ReleaseBot:93");
    // Hidden cards are not dispatchable either: no double answer.
    await expect(a.dispatchDecision({ cardId: "orca:ReleaseBot:93", botName: "ReleaseBot", itemNumber: 93, direction: "left", ...live }, "live")).rejects.toMatchObject({ code: "unknown_card" });
  });
  test("released after the TTL", async () => {
    const { a, tick } = await setup(60_000);
    tick(60_000);
    expect(await ids(a)).toContain("orca:ReleaseBot:93");
  });
  test("released at once when the bot asks again (new eventId)", async () => {
    const { w, a } = await setup();
    const again = structuredClone(RELEASE_93_V2.events[0]!);
    again.id = "sandbox-v2-93-again";
    w.events[93]!.push(again);
    const q = await a.fetchQueue();
    const card = q.cards.find((c) => c.id === "orca:ReleaseBot:93");
    expect(card?.eventId).toBe("sandbox-v2-93-again");
    expect(q.awaitingBot).toBe(0);
  });
  test("released when the bot moved the item out of needs-you (and it comes back later)", async () => {
    const { w, a } = await setup();
    const saved = w.items.ReleaseBot!;
    w.items.ReleaseBot = [];
    expect((await a.fetchQueue()).awaitingBot).toBe(0);
    w.items.ReleaseBot = saved;
    expect(await ids(a)).toContain("orca:ReleaseBot:93");
  });
  test("a failed bot listing keeps the guard (no release on errors)", async () => {
    const w = world();
    let failRel = false;
    const base = runnerFor(w);
    const a = new OrcaAdapter(async (args) => (failRel && args[2] === "list" && args.includes("ReleaseBot") ? { code: 1, stdout: "", stderr: "down" } : base(args)), () => null);
    await a.fetchQueue();
    await a.dispatchDecision({ cardId: "orca:ReleaseBot:93", botName: "ReleaseBot", itemNumber: 93, direction: "left", ...live }, "live");
    failRel = true;
    expect((await a.fetchQueue()).awaitingBot).toBe(1);
    failRel = false;
    expect(await ids(a)).not.toContain("orca:ReleaseBot:93");
  });
  test("a comment hand-off is guarded too; a wall swipe sends nothing and keeps the card", async () => {
    const w = world();
    const a = new OrcaAdapter(runnerFor(w), () => null);
    await a.fetchQueue();
    await expect(a.dispatchDecision({ cardId: "orca:DesignBot:103", botName: "DesignBot", itemNumber: 103, answers: [{ q: 0, dir: "down" }, { q: 1, dir: "right" }], ...live }, "live")).rejects.toMatchObject({ code: "wall" });
    expect(w.sends).toHaveLength(0);
    expect(await ids(a)).toContain("orca:ReleaseBot:93");
    await a.dispatchComment({ cardId: "orca:DesignBot:103", botName: "DesignBot", itemNumber: 103, text: "詳しく", chips: [], ...live }, "live");
    expect(await ids(a)).toEqual(["orca:ReleaseBot:93"]);
  });
});

describe("mapItemToCard stays pure for the guard", () => {
  test("the card id and eventId the guard keys on", () => {
    const c = mapItemToCard("ReleaseBot", RELEASE_93_V2.item, RELEASE_93_V2.events, () => null);
    expect([c.id, c.eventId]).toEqual(["orca:ReleaseBot:93", "sandbox-v2-93"]);
  });
});

describe("client: the edges of the question on screen", () => {
  test("option rows: 4 options read → ← ↑ ↓ (slot 4 is a real down pick); a 5th is a tap-only '·' row", async () => {
    const { listStepOptions, MORE_GLYPH } = await import("../../src/client/card-view");
    const rows = listStepOptions(byKey("release-93-v2"), 0);
    expect(rows.map((r) => [r.num, r.arrow, r.dir])).toEqual([["01", "→", "right"], ["02", "←", "left"], ["03", "↑", "up"], ["04", "↓", "down"]]);
    expect(rows[3]!.pick).toEqual({ q: 0, dir: "down" });
    const five = listStepOptions(withFifth(byKey("release-93-v2")), 0);
    expect(MORE_GLYPH).toBe("·");
    expect(five.map((r) => r.arrow)).toEqual(["→", "←", "↑", "↓", "·"]);
    expect(five[4]!.pick).toEqual({ q: 0, more: 0 });
    expect(listStepOptions(byKey("editorial-100"), 0).map((r) => r.arrow)).toEqual(["→", "←"]);
  });
  test("a sequence step swaps all 4 edges to that question's own choices (down a wall when it has <= 3)", async () => {
    const { activeChoices, activeMore, isSequence } = await import("../../src/client/card-view");
    const seq = byKey("editorial-100-seq");
    expect(isSequence(seq)).toBe(true);
    expect(isSequence(byKey("release-93-v2"))).toBe(false);
    const s2 = activeChoices(seq, 2);
    expect(s2.right!.label).toBe(seq.questions[2]!.choices.right!.label);
    expect(s2).toBe(seq.questions[2]!.choices);
    expect(s2.down).toBeNull();
    expect(activeChoices(seq, 0)).toBe(seq.choices);
    expect(activeMore(byKey("release-93-v2"), 0)).toEqual([]);
    expect(activeChoices(byKey("release-93-v2"), 0).down!.label).toBe("ログイン不要の自動公開にする");
  });
});
