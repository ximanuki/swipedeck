// Cross-item misdelivery regression: a comment / 分からん / decision opened on card A must never reach
// card B when a live refresh removes A from "Needs you" and slides B into A's slot.
// Client: immutable target snapshots + DeckState.take(by id) + the comment drawer's stale lock.
// Server: optional expected-target fields -> 409 target_mismatch / stale_target before any dispatch.
// Every bot name, item number and title here is a synthetic fixture.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { createApp, type App } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { readExpectedTarget, verifyTarget } from "../../src/server/target-guard";
import { DeckState } from "../../src/client/state";
import { expectationOf, payloadTarget, snapshotOf, targetStatus } from "../../src/client/target";
import type { BotStatus, Card } from "../../src/shared/types";
import { installMiniDom, type InstalledDom, type MiniElement } from "./helpers/mini-dom";

const cardA = (): Card => ({ id: "orca:Storyteller:155", source: "live", botName: "Storyteller", itemNumber: 155, title: "Chapter 6 narration check", eventId: "evt-a1" }) as unknown as Card;
const cardB = (): Card => ({ id: "orca:Commuter:197", source: "live", botName: "Commuter", itemNumber: 197, title: "Metro commute helper", eventId: "evt-b1" }) as unknown as Card;
const bot = (name: string): BotStatus => ({ id: name, name, paused: false, chats: 1, needsYou: 1, inProgress: 0, led: "idle" }) as unknown as BotStatus;

describe("target snapshot (client, pure)", () => {
  test("snapshotOf is frozen and carries id / bot / item / ask event / title", () => {
    const snap = snapshotOf(cardA());
    expect(Object.isFrozen(snap)).toBe(true);
    expect(snap).toMatchObject({ cardId: "orca:Storyteller:155", bot: "Storyteller", itemNumber: 155, askEventId: "evt-a1", title: "Chapter 6 narration check" });
    expect(payloadTarget(snap)).toMatchObject({ cardId: "orca:Storyteller:155", botName: "Storyteller", itemNumber: 155, expectedCardId: "orca:Storyteller:155", expectedBot: "Storyteller", expectedItemNumber: 155, expectedAskEventId: "evt-a1" });
    const inbox = snapshotOf({ ...cardA(), id: "inbox:0123456789abcdef01234567", eventId: "0123456789abcdef01234567" } as Card);
    expect(expectationOf(inbox).expectedAskId).toBe("0123456789abcdef01234567");
  });
  test("targetStatus: live / gone / changed (same item, newer ask)", () => {
    const snap = snapshotOf(cardA());
    expect(targetStatus(snap, [cardA(), cardB()])).toBe("live");
    expect(targetStatus(snap, [cardB()])).toBe("gone");
    expect(targetStatus(snap, [{ ...cardA(), eventId: "evt-a2" } as Card, cardB()])).toBe("changed");
  });
});

describe("live-sync race (#155 leaves Needs you, #197 slides into index 0)", () => {
  test("the deck view moves on, but a take bound to A never takes B", () => {
    const s = new DeckState();
    s.load([cardA(), cardB()], [bot("Storyteller"), bot("Commuter")], "live");
    expect(s.current()!.id).toBe(cardA().id);
    const snap = snapshotOf(s.current()!); // comment drawer opened on A
    const { activeLeft } = s.sync([cardB()], [bot("Storyteller"), bot("Commuter")], "live");
    expect(activeLeft).toBe(cardA().id);
    expect(s.current()!.id).toBe(cardB().id); // the old bug: re-reading current() here would target B
    expect(targetStatus(snap, s.cards)).toBe("gone");
    expect(s.take("comment", null, snap.cardId)).toBeNull();
    expect(s.cards.map((c) => c.id)).toEqual([cardB().id]);
    expect(s.processed).toBe(0);
  });
  test("take(by id) removes exactly that card and keeps the viewed card when it is another one", () => {
    const s = new DeckState();
    s.load([cardA(), cardB()], [bot("Storyteller"), bot("Commuter")], "live");
    s.stepCard(1); // viewing B
    const e = s.take("comment", null, cardA().id)!;
    expect(e.card.id).toBe(cardA().id);
    expect(s.current()!.id).toBe(cardB().id);
  });
  test("an unchanged viewed card survives a refresh that drops an earlier card (stable id, not index)", () => {
    const s = new DeckState();
    s.load([cardA(), cardB()], [], "live");
    s.stepCard(1); // viewing B at index 1
    const { activeLeft } = s.sync([cardB()], [], "live");
    expect(activeLeft).toBeNull();
    expect(s.current()!.id).toBe(cardB().id);
  });
});

describe("server target guard (pure)", () => {
  const payload = { cardId: "orca:Commuter:197", botName: "Commuter", itemNumber: 197 };
  test("absent fields keep older clients working", () => {
    expect(readExpectedTarget({})).toBeNull();
    expect(() => verifyTarget(payload, null, null)).not.toThrow();
  });
  test("payload vs expected mismatch -> 409 target_mismatch", () => {
    const exp = readExpectedTarget({ expectedCardId: "orca:Storyteller:155", expectedBot: "Storyteller", expectedItemNumber: 155 });
    try {
      verifyTarget(payload, exp, cardB());
      throw new Error("no throw");
    } catch (e) {
      expect((e as { status: number }).status).toBe(409);
      expect((e as { code: string }).code).toBe("target_mismatch");
    }
  });
  test("resolved record gone or ask replaced -> 409 stale_target; bad types -> 400", () => {
    const a = { cardId: cardA().id, botName: "Storyteller", itemNumber: 155 };
    expect(() => verifyTarget(a, readExpectedTarget({ expectedCardId: cardA().id }), null)).toThrow(/no longer waiting/);
    expect(() => verifyTarget(a, readExpectedTarget({ expectedAskEventId: "evt-a1" }), { ...cardA(), eventId: "evt-a9" } as Card)).toThrow(/no longer waiting/);
    expect(() => verifyTarget(a, readExpectedTarget({ expectedAskEventId: "evt-a1" }), cardA())).not.toThrow();
    expect(() => readExpectedTarget({ expectedItemNumber: "155" })).toThrow(/positive integer/);
    expect(() => readExpectedTarget({ expectedBot: 7 })).toThrow(/non-empty string/);
  });
});

// ---------------------------------------------------------------------------
// HTTP: a fake Orca with two bots. Item 155 can leave Needs you between queue reads.
// ---------------------------------------------------------------------------
const ORIGIN = "http://127.0.0.1:4177";
let dir: string;
let app: App;
let inboxApp: App;
const sends: string[][] = [];
let storytellerWaiting = true;
let storytellerEvent = "evt-a1";
const INBOX_TOKEN = "i".repeat(43);

const runner: Runner = async (args) => {
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  if (args[0] === "bot" && args[1] === "list") {
    return ok({ bots: [{ id: "1", name: "Storyteller", paused: false, chats: { count: 1 } }, { id: "2", name: "Commuter", paused: false, chats: { count: 1 } }] });
  }
  if (args[0] === "orchestration") {
    sends.push(args);
    return ok({});
  }
  const botIdx = args.indexOf("--bot");
  const who = botIdx >= 0 ? args[botIdx + 1] : "";
  if (args[2] === "list") {
    if (who === "Storyteller") {
      return storytellerWaiting
        ? ok({ items: [{ number: 155, title: "Chapter 6 narration check", question: { eventId: storytellerEvent, decisions: [] } }], counts: { needs_you: 1 } })
        : ok({ items: [], counts: { needs_you: 0, in_progress: 1 } });
    }
    return ok({ items: [{ number: 197, title: "Metro commute helper", question: { eventId: "evt-b1", decisions: [] } }], counts: { needs_you: 1 } });
  }
  if (args[2] === "show") {
    const n = Number(args[3]);
    if (n === 155) return ok({ item: { number: 155, owner: { name: "Storyteller" }, title: "Chapter 6 narration check", question: { eventId: storytellerEvent, decisions: [] } }, events: [] });
    return ok({ item: { number: 197, owner: { name: "Commuter" }, title: "Metro commute helper", question: { eventId: "evt-b1", decisions: [] } }, events: [] });
  }
  return ok({});
};

function baseOpts() {
  return {
    publicDir: resolve(import.meta.dir, "../../public"),
    mediaPolicy: buildMediaPolicy({ roots: [dir] }),
    allowedHosts: buildAllowedHosts(""),
    token: "x".repeat(43),
    lexiconPath: join(dir, "LEXICON.md"),
    historyStorePath: null,
    botAvatars: new BotAvatars({ botsDir: join(dir, "no-bots"), assetsDir: join(dir, "no-assets") }),
  };
}

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-target-")));
  app = createApp({ ...baseOpts(), runner, providers: "orca" });
  inboxApp = createApp({ ...baseOpts(), providers: "inbox", inboxToken: INBOX_TOKEN, inboxStorePath: null });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const getQueue = async (target: App) => (await (await target.fetch(new Request(`${ORIGIN}/api/queue?mode=live`, { headers: { host: "127.0.0.1:4177" } }))).json()) as { cards: Card[] };
function post(target: App, path: string, body: unknown) {
  return target.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { host: "127.0.0.1:4177", origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": target.token },
      body: JSON.stringify(body),
    }),
  );
}
const live = { mode: "live", confirmLive: true };

describe("HTTP 409 target guard (Orca)", () => {
  test("comment for B carrying A's expected target -> 409 target_mismatch, nothing sent", async () => {
    storytellerWaiting = true;
    storytellerEvent = "evt-a1";
    const q = await getQueue(app);
    expect(q.cards.map((c) => c.itemNumber).sort()).toEqual([155, 197]);
    const before = sends.length;
    const r = await post(app, "/api/comment", {
      cardId: "orca:Commuter:197",
      botName: "Commuter",
      itemNumber: 197,
      text: "meant for the narration item",
      chips: [],
      ...live,
      ...expectationOf(snapshotOf(q.cards.find((c) => c.itemNumber === 155)!)),
    });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { code: string }).code).toBe("target_mismatch");
    expect(sends.length).toBe(before);
  });
  test("A left Needs you: comment / clarify / decide bound to A -> 409 stale_target, B untouched", async () => {
    storytellerWaiting = true;
    const q = await getQueue(app);
    const snapA = snapshotOf(q.cards.find((c) => c.itemNumber === 155)!);
    storytellerWaiting = false; // the bot started working on #155
    const q2 = await getQueue(app);
    expect(q2.cards.map((c) => c.itemNumber)).toEqual([197]);
    const before = sends.length;
    for (const [path, extra] of [
      ["/api/comment", { text: "draft", chips: [] }],
      ["/api/clarify", { reason: "visual", unknownTerms: [] }],
      ["/api/decide", { direction: "right" }],
    ] as const) {
      const r = await post(app, path, { ...payloadTarget(snapA), ...extra, ...live });
      expect(r.status).toBe(409);
      expect(((await r.json()) as { code: string }).code).toBe("stale_target");
    }
    expect(sends.length).toBe(before);
  });
  test("a newer ask on the same item -> 409 stale_target", async () => {
    storytellerWaiting = true;
    storytellerEvent = "evt-a1";
    const snapA = snapshotOf((await getQueue(app)).cards.find((c) => c.itemNumber === 155)!);
    storytellerEvent = "evt-a2";
    await getQueue(app);
    const r = await post(app, "/api/comment", { ...payloadTarget(snapA), text: "x", chips: [], ...live });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { code: string }).code).toBe("stale_target");
    storytellerEvent = "evt-a1";
  });
  test("matching expected target sends to exactly that item; legacy payloads without fields still work", async () => {
    storytellerWaiting = true;
    const q = await getQueue(app);
    const snapB = snapshotOf(q.cards.find((c) => c.itemNumber === 197)!);
    const before = sends.length;
    const r = await post(app, "/api/comment", { ...payloadTarget(snapB), text: "ok", chips: [], ...live });
    expect(r.status).toBe(200);
    expect(sends.length).toBe(before + 1);
    const sent = sends.at(-1)!;
    expect(sent[sent.indexOf("--to") + 1]).toBe("bot:Commuter");
    expect(sent[sent.indexOf("--item") + 1]).toBe("197");
    const q2 = await getQueue(app);
    const a = q2.cards.find((c) => c.itemNumber === 155)!;
    const legacy = await post(app, "/api/comment", { cardId: a.id, botName: a.botName, itemNumber: a.itemNumber, text: "legacy", chips: [], ...live });
    expect(legacy.status).toBe(200);
  });
});

describe("HTTP 409 target guard (inbox)", () => {
  const ask = async (agent: string, title: string) => {
    const r = await inboxApp.fetch(
      new Request(`${ORIGIN}/api/inbox/asks`, {
        method: "POST",
        headers: { host: "127.0.0.1:4177", authorization: `Bearer ${INBOX_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ agent, title, question: "OK?", options: [{ label: "Yes", reversible: true }, { label: "No", reversible: true }] }),
      }),
    );
    return ((await r.json()) as { cardId: string }).cardId;
  };
  test("A withdrawn while composing: comment bound to A -> 409 stale_target; B stays pending", async () => {
    const aId = await ask("Storyteller", "Chapter 6 narration check");
    const bId = await ask("Commuter", "Metro commute helper");
    const q = await getQueue(inboxApp);
    const snapA = snapshotOf(q.cards.find((c) => c.id === aId)!);
    const snapB = snapshotOf(q.cards.find((c) => c.id === bId)!);
    expect(snapA.askId).toBe(aId.slice("inbox:".length));
    // Mismatch first: B's payload carrying A's expectation.
    const mm = await post(inboxApp, "/api/comment", { ...payloadTarget(snapB), ...expectationOf(snapA), text: "x", chips: [], ...live });
    expect(mm.status).toBe(409);
    expect(((await mm.json()) as { code: string }).code).toBe("target_mismatch");
    await inboxApp.fetch(new Request(`${ORIGIN}/api/inbox/asks/${snapA.askId}`, { method: "DELETE", headers: { host: "127.0.0.1:4177", authorization: `Bearer ${INBOX_TOKEN}` } }));
    const r = await post(inboxApp, "/api/comment", { ...payloadTarget(snapA), text: "draft", chips: [], ...live });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { code: string }).code).toBe("stale_target");
    const after = await getQueue(inboxApp);
    expect(after.cards.map((c) => c.id)).toEqual([bId]);
  });
});

// ---------------------------------------------------------------------------
// Comment drawer (mini DOM): stale target keeps the draft, the pill and blocks Send.
// ---------------------------------------------------------------------------
describe("comment drawer stale lock", () => {
  let dom: InstalledDom;
  let drawerMod: typeof import("../../src/client/voice-drawer");
  beforeAll(async () => {
    dom = installMiniDom({ language: "ja-JP" });
    drawerMod = await import("../../src/client/voice-drawer");
  });
  afterAll(() => dom.restore());

  test("A leaves mid-composition: draft intact, pill locked on A, Send blocked, no submit", () => {
    const mk = (tag: string) => document.createElement(tag) as unknown as MiniElement;
    const els = { backdrop: mk("div"), drawer: mk("div"), target: mk("p"), chips: mk("div"), input: mk("textarea"), voiceBtn: mk("button"), voiceText: mk("span"), voiceStatus: mk("span"), noteSave: mk("button"), noteClear: mk("button"), send: mk("button"), close: mk("button"), stale: mk("div") };
    els.backdrop.hidden = true;
    const submits: Array<{ text: string }> = [];
    let accept = true;
    const d = new drawerMod.VoiceDrawer(els as unknown as import("../../src/client/voice-drawer").DrawerEls, (s) => {
      submits.push(s);
      return accept;
    }, () => {}, undefined, undefined, null);
    const ui: { note: string; draftNote?: string } = { note: "" };
    d.open(cardA(), ui);
    expect(els.target.dataset.cardId).toBe(cardA().id);
    expect(els.target.querySelector("[data-testid=target-pill-number]")!.textContent).toBe("#155");
    els.input.value = "please slow the lighthouse scene narration a little";
    els.input.dispatchEvent(new (globalThis as unknown as { CustomEvent: new (t: string) => Event }).CustomEvent("input") as never);
    expect(els.send.disabled).toBe(false);

    d.setTargetStatus("gone");
    expect(els.send.disabled).toBe(true);
    expect(els.noteSave.disabled).toBe(true);
    expect(els.stale.hidden).toBe(false);
    expect(els.stale.querySelector("[data-testid=comment-stale-copy]")).toBeTruthy();
    expect(els.target.dataset.cardId).toBe(cardA().id);
    expect(els.target.dataset.state).toBe("gone");
    els.send.click();
    els.noteClear.click();
    expect(submits).toEqual([]);
    expect(els.input.value).toBe("please slow the lighthouse scene narration a little");
    expect(d.target!.cardId).toBe(cardA().id);

    // The host refusing (returns false) keeps the drawer open with the draft.
    d.setTargetStatus("live");
    accept = false;
    els.send.click();
    expect(submits.length).toBe(1);
    expect(els.backdrop.hidden).toBe(false);
    expect(els.input.value).toBe("please slow the lighthouse scene narration a little");
  });
});

// ---------------------------------------------------------------------------
// Round 2: server queue-read ordering and ask-round reset of multi-question state.
// ---------------------------------------------------------------------------
describe("Orca answer-target cache ordering", () => {
  test("an older queue read that finishes late never resurrects a card that left Needs you", async () => {
    const { OrcaAdapter } = await import("../../src/server/orca-adapter");
    let waiting = true;
    let releaseSlow: (() => void) | null = null;
    let slowNext = false;
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    const r: Runner = async (args) => {
      if (args[0] === "bot") {
        if (args[1] === "list") return ok({ bots: [{ id: "1", name: "Storyteller", paused: false, chats: { count: 1 } }] });
        if (args[2] === "list") {
          const items = waiting ? [{ number: 155, title: "t", question: { eventId: "evt-a1" } }] : [];
          if (slowNext) {
            slowNext = false;
            await new Promise<void>((res) => (releaseSlow = res));
          }
          return ok({ items, counts: { needs_you: items.length } });
        }
        if (args[2] === "show") return ok({ item: { number: 155, owner: { name: "Storyteller" }, title: "t", question: { eventId: "evt-a1" } }, events: [] });
      }
      return ok({});
    };
    const a = new OrcaAdapter(r, () => null as never);
    slowNext = true;
    const slow = a.fetchQueue(); // started while #155 still waits, stalls in the list call
    await Bun.sleep(5);
    waiting = false;
    const fast = await a.fetchQueue(); // newer read: #155 is gone
    expect(fast.cards).toEqual([]);
    releaseSlow!();
    await slow;
    expect(a.peekCard("orca:Storyteller:155")).toBeNull();
  });
});

describe("ask round reset (multi-question picks / step)", () => {
  test("a new askEventId on the same card id resets step, picks and selections", async () => {
    const { newCardUi, reconcileAskRound } = await import("../../src/client/card-view");
    const ui = newCardUi();
    expect(reconcileAskRound(ui, { eventId: "evt-1" })).toBe(false);
    ui.step = 2;
    ui.picks = [{ q: 0, dir: "right" }, { q: 1, dir: "left" }];
    ui.selected = [{ q: 0, dir: "right" }];
    ui.armedMore = 4;
    expect(reconcileAskRound(ui, { eventId: "evt-1" })).toBe(false);
    expect(ui.step).toBe(2);
    expect(reconcileAskRound(ui, { eventId: "evt-2" })).toBe(true);
    expect(ui).toMatchObject({ step: 0, picks: [], selected: [], armedMore: null, askEventId: "evt-2" });
  });
});
