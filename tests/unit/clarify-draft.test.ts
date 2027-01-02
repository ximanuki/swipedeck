// Item #817: what was written on the わからん sheet outlives the sheet, for its own question only, and every
// object URL has one owner that releases it once. SPEC §4.6: D1–D15, I-D1–I-D5.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Card } from "../../src/shared/types";
import { disconnectHorizontalEdgeFades } from "../../src/client/scroll-edge-fade";
import type { ClarifyDraft } from "../../src/client/sheets/clarify";
import { installMiniDom, MiniEvent, type InstalledDom, type MiniElement } from "./helpers/mini-dom";

let dom: InstalledDom;
let clarify: typeof import("../../src/client/sheets/clarify");
let tg: typeof import("../../src/client/target");
let i18n: typeof import("../../src/client/i18n");
const real = { style: globalThis.getComputedStyle, fetch: globalThis.fetch, make: URL.createObjectURL, free: URL.revokeObjectURL };
let made = 0;
let freed: string[] = [];
let upload: () => Promise<Response>;

/** The deck the sheet looks at. */
let deck: Card[] = [];
let step = 0;
let accept = true;
let sent: Array<{ target: import("../../src/client/target").TargetSnapshot; draft: ClarifyDraft; body: Record<string, unknown> }> = [];

let ids = 0;
function newCard(questions = 1): Card {
  const n = ++ids;
  return {
    id: `item:${n}`, source: "live", botName: "Forge", itemNumber: n, eventId: `evt-${n}-1`, title: `T${n}`, question: "Q", choices: [], body: "", gist: "",
    layers: { decide: "", stopped: "", reassurance: "", original: "", terms: [] },
    questions: Array.from({ length: questions }, (_, index) => ({ index, prompt: `問い${index + 1}`, choices: [], options: [] })),
  } as unknown as Card;
}
const nextRound = (c: Card): Card => ({ ...c, eventId: `${c.eventId}-next` });
const snap = (c: Card, q = 0) => tg.withQuestion(tg.snapshotOf(c), c, q);

const $ = (id: string) => document.getElementById(id) as unknown as MiniElement;
const testid = (id: string) => document.querySelector(`[data-testid="${id}"]`) as unknown as MiniElement;
/** detail 0: by keyboard, which the guard against a tap meant for what was there before lets through. */
const click = (el: Element | MiniElement) => (el as MiniElement).dispatchEvent(new MiniEvent("click", { bubbles: true, detail: 0 }) as never);
const press = (id: string) => click(testid(id));
const type = (id: string, value: string) => { $(id).value = value; $(id).dispatchEvent(new MiniEvent("input") as never); };
async function attach(name = "a.png"): Promise<string> {
  ($("clarifyAttachInput") as unknown as { files: File[] }).files = [new File(["x"], name, { type: "image/png" })];
  $("clarifyAttachInput").dispatchEvent(new MiniEvent("change") as never);
  const url = `blob:${made}`;
  await Bun.sleep(5);
  return url;
}
async function send(): Promise<void> {
  click($("clarifySend"));
  await Bun.sleep(5);
}
const openOn = (c: Card, q = 0) => { deck = [c]; step = q; clarify.openClarify(); };
const all = (prefix: string, state: string) => [...document.querySelectorAll<HTMLElement>("#clarifySheet [data-testid]")].filter((e) => e.dataset.testid!.startsWith(prefix) && e.getAttribute(state) === "true");
const shown = () => ({
  reasons: all("clarify-reason-", "aria-checked").map((b) => b.dataset.reason),
  words: [...document.querySelectorAll("#termChips [data-word]")].filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => (b as HTMLElement).dataset.word),
  style: (document.querySelector('#visualChips [aria-checked="true"]') as HTMLElement).dataset.visual,
  term: $("termInput").value, note: $("clarifyNote").value,
  chips: all("clarify-quick-chip-", "aria-pressed").length,
  files: [...document.querySelectorAll("#clarifyStaging .staged-thumb")].map((i) => i.getAttribute("src") ?? (i as HTMLImageElement).src),
});
const EMPTY = { reasons: [], words: [], style: "auto", term: "", note: "", chips: 0, files: [] };
const sweep = (cards: Card[], waiting: Card[] | null = null, pending: string[] = []) =>
  clarify.sweepClarifyDrafts(cards, waiting && new Set(waiting.map((c) => c.id)), new Set(pending));

beforeAll(async () => {
  dom = installMiniDom({ language: "ja-JP" });
  // The glyph SVGs and the drag-in tiles need nothing more than a parent.
  Object.defineProperty(document, "createDocumentFragment", { configurable: true, value: () => document.createElement("div") });
  globalThis.getComputedStyle = (() => ({ display: "block" })) as unknown as typeof getComputedStyle;
  globalThis.fetch = ((url: string, init?: RequestInit) => (init?.method === "HEAD" ? Promise.resolve(new Response(null, { status: 200 })) : upload())) as unknown as typeof fetch;
  URL.createObjectURL = () => `blob:${++made}`;
  URL.revokeObjectURL = (url: string) => void freed.push(url);
  i18n = await import("../../src/client/i18n");
  i18n.setLocale("ja", { persist: false });
  clarify = await import("../../src/client/sheets/clarify");
  tg = await import("../../src/client/target");
  const mk = (tag: string, id: string, ...kids: HTMLElement[]) => {
    const el = document.createElement(tag);
    el.id = id;
    el.append(...kids);
    return el;
  };
  const entry = mk("div", "clarifyEntry",
    mk("div", "clarifyStaging"), mk("p", "clarifyAttachStatus"), mk("label", "clarifyAttach"), mk("input", "clarifyAttachInput"), mk("textarea", "clarifyNote"));
  entry.className = "dr-entry";
  const backdrop = mk("div", "clarifyBackdrop",
    mk("section", "clarifySheet",
      mk("h2", "clarifyTitle"), mk("button", "clarifyClose"),
      mk("div", "clarifyBody",
        mk("p", "clarifyTarget"), mk("span", "clarifyCount"), mk("div", "clarifyStale"),
        mk("div", "clarifyReasons", mk("div", "clarifyPanel",
          mk("section", "termPick", mk("div", "termChips"), mk("input", "termInput"), mk("button", "termAdd")),
          mk("section", "visualPick", mk("div", "visualChips"), mk("p", "visualNote")))),
        mk("div", "clarifyPrompts"), entry),
      mk("p", "clarifyPreview", mk("b", "clarifyPreviewLabel"), mk("span", "clarifyPreviewText")), mk("button", "clarifySend")));
  backdrop.hidden = true;
  // Nothing scrolls here.
  for (const el of [entry, ...["termPick", "visualPick", "clarifyPanel", "clarifyPrompts"].map((id) => backdrop.querySelector(`#${id}`)!)]) el.scrollIntoView = () => {};
  document.body.append(mk("button", "openClarify"), backdrop);
  clarify.initClarifySheet({
    current: () => deck[0], isBusy: () => false, knownWords: () => [], stepOf: () => step, closeViewer: () => {},
    status: (target) => tg.targetStatus(target, deck),
    send: (target, body, _title, draft) => { if (accept) sent.push({ target, draft, body: { ...body } }); return accept; },
  });
});
afterAll(() => {
  disconnectHorizontalEdgeFades(document.body);
  clarify.closeClarifySheet();
  i18n.resetLocaleForTests();
  if (real.style) globalThis.getComputedStyle = real.style;
  else delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle;
  globalThis.fetch = real.fetch;
  URL.createObjectURL = real.make;
  URL.revokeObjectURL = real.free;
  dom.restore();
});
beforeEach(() => {
  const clean = newCard();
  clarify.closeClarifySheet();
  deck = [];
  // Nothing of an earlier test is waiting anywhere.
  sweep([clean], [clean]);
  made = 0;
  freed = [];
  sent = [];
  accept = true;
  upload = () => Promise.resolve(Response.json({ ok: true, attachment: { id: made.toString(16).padStart(32, "0"), name: "a.png", kind: "image", mime: "image/png", size: 1 } }));
});

/** Two reasons, a picked and a typed word, a way to show it, a note, a quick reply and a file. */
async function fillAll(): Promise<ReturnType<typeof shown>> {
  press("clarify-reason-term");
  press("clarify-reason-visual");
  $("termInput").value = "OIDC";
  click($("termAdd"));
  press("clarify-visual-video");
  type("clarifyNote", "  前後の空白も残る ");
  press("clarify-quick-chip-0");
  $("termInput").value = "途中の字";
  await attach();
  const now = shown();
  expect(now).toMatchObject({ reasons: ["term", "visual"], words: ["OIDC"], style: "video", term: "途中の字", chips: 1, files: ["blob:1"] });
  return now;
}

describe("closing and opening again", () => {
  test("D1, D2: everything comes back, and the file is the same one", async () => {
    const c = newCard();
    openOn(c);
    const filled = await fillAll();
    clarify.closeClarifySheet();
    expect(freed).toEqual([]);
    openOn(c);
    expect(shown()).toEqual(filled);
    expect(clarify.hasUnsavedClarify()).toBe(true);
  });
  test("spaces and line breaks in the note come back as typed", () => {
    const c = newCard();
    openOn(c);
    type("clarifyNote", "  1行目\n\n 2行目 ");
    clarify.closeClarifySheet();
    openOn(c);
    expect(shown().note).toBe("  1行目\n\n 2行目 ");
  });
  test("a note with a quick reply comes back once, and the reply can be taken out again", () => {
    const c = newCard();
    openOn(c);
    type("clarifyNote", "例");
    press("clarify-quick-chip-0");
    const { note } = shown();
    clarify.closeClarifySheet();
    openOn(c);
    expect(shown().note).toBe(note);
    press("clarify-quick-chip-0");
    expect(shown().note).toBe("例");
  });
  test("a word added by hand comes back only while it is picked", () => {
    const c = newCard();
    openOn(c);
    press("clarify-reason-term");
    for (const word of ["のこす言葉", "はずす言葉"]) { $("termInput").value = word; click($("termAdd")); }
    click(document.querySelector('[data-word="はずす言葉"]')!);
    clarify.closeClarifySheet();
    openOn(c);
    expect(shown().words).toEqual(["のこす言葉"]);
    expect(document.querySelector('[data-word="はずす言葉"]')).toBeNull();
  });
  test("I-D4: a picked word stays though its reason is off, and is not sent", async () => {
    const c = newCard();
    openOn(c);
    press("clarify-reason-term");
    $("termInput").value = "OIDC";
    click($("termAdd"));
    press("clarify-reason-term");
    clarify.closeClarifySheet();
    openOn(c);
    press("clarify-reason-why");
    await send();
    expect(sent[0]!.body.unknownTerms).toEqual([]);
    expect(sent[0]!.draft.words).toEqual(["OIDC"]);
  });
  test("D4: another card and another question start empty, and each keeps its own", () => {
    const [a, b] = [newCard(2), newCard()];
    openOn(a, 0);
    type("clarifyNote", "A の問い1");
    clarify.closeClarifySheet();
    openOn(a, 1);
    expect(shown()).toEqual(EMPTY);
    type("clarifyNote", "A の問い2");
    clarify.closeClarifySheet();
    openOn(b);
    expect(shown()).toEqual(EMPTY);
    clarify.closeClarifySheet();
    openOn(a, 0);
    expect(shown().note).toBe("A の問い1");
    clarify.closeClarifySheet();
    openOn(a, 1);
    expect(shown().note).toBe("A の問い2");
  });
  test("an upload that ends after the sheet closed is ready when it opens again", async () => {
    const c = newCard();
    let done!: (r: Response) => void;
    const ok = upload;
    upload = () => new Promise((resolve) => (done = resolve));
    openOn(c);
    await attach();
    clarify.closeClarifySheet();
    expect(clarify.hasUnsavedClarify()).toBe(true);
    done(await ok());
    await Bun.sleep(5);
    openOn(c);
    expect(document.querySelector("#clarifyStaging [data-uploading=true]")).toBeNull();
    expect(shown().files).toEqual(["blob:1"]);
  });
});

describe("D3: one meaning of empty", () => {
  test("opened and closed: nothing waits", () => {
    const c = newCard();
    openOn(c);
    clarify.closeClarifySheet();
    expect(clarify.hasUnsavedClarify()).toBe(false);
  });
  test("everything taken back by hand: nothing waits, and the file is released once", async () => {
    const c = newCard();
    openOn(c);
    await fillAll();
    clarify.closeClarifySheet();
    openOn(c);
    press("clarify-reason-term");
    press("clarify-reason-visual");
    click(document.querySelector('[data-word="OIDC"]')!);
    press("clarify-visual-auto");
    press("clarify-quick-chip-0");
    type("clarifyNote", "");
    $("termInput").value = "";
    press("staged-remove");
    clarify.closeClarifySheet();
    expect(clarify.hasUnsavedClarify()).toBe(false);
    openOn(c);
    expect(shown()).toEqual(EMPTY);
    expect(freed).toEqual(["blob:1"]);
  });
  test("spaces and line breaks alone are empty", () => {
    const c = newCard();
    openOn(c);
    type("clarifyNote", " \n　");
    $("termInput").value = "  ";
    clarify.closeClarifySheet();
    expect(clarify.hasUnsavedClarify()).toBe(false);
    openOn(c);
    expect(shown()).toEqual(EMPTY);
  });
  const only: Array<[string, () => unknown, (now: ReturnType<typeof shown>) => unknown]> = [
    ["a reason", () => press("clarify-reason-why"), (s) => s.reasons.length],
    ["a picked word", () => { $("termInput").value = "OIDC"; click($("termAdd")); }, (s) => s.words.length],
    ["a word not added yet", () => { $("termInput").value = "OI"; }, (s) => s.term],
    ["a way to show it", () => press("clarify-visual-video"), (s) => s.style === "video"],
    ["a note", () => type("clarifyNote", "x"), (s) => s.note],
    ["a quick reply", () => press("clarify-quick-chip-0"), (s) => s.chips],
    ["a file", () => attach(), (s) => s.files.length],
  ];
  for (const [name, act, kept] of only) {
    test(`${name} alone is kept`, async () => {
      const c = newCard();
      openOn(c);
      await act();
      clarify.closeClarifySheet();
      expect(clarify.hasUnsavedClarify()).toBe(true);
      openOn(c);
      expect(kept(shown())).toBeTruthy();
    });
  }
});

describe("sending", () => {
  test("D5: the draft leaves with the send, files and all; nothing waits on the card", async () => {
    const c = newCard();
    openOn(c);
    const filled = await fillAll();
    await send();
    expect(sent.length).toBe(1);
    expect(freed).toEqual([]);
    expect(sent[0]!.draft).toMatchObject({ note: filled.note, words: ["OIDC"], term: "途中の字", visualStyle: "video" });
    expect(sent[0]!.draft.files!.items.map((i) => i.objectUrl)).toEqual(["blob:1"]);
    expect(clarify.hasUnsavedClarify()).toBe(false);
    openOn(c);
    expect(shown()).toEqual(EMPTY);
  });
  test("D6: refused on the spot, the sheet stays open with everything on it", async () => {
    openOn(newCard());
    const filled = await fillAll();
    accept = false;
    await send();
    expect(shown()).toEqual(filled);
    expect(freed).toEqual([]);
  });
  test("D7: closed while the file is being checked: not sent, and it waits", async () => {
    const c = newCard();
    openOn(c);
    const filled = await fillAll();
    click($("clarifySend"));
    clarify.closeClarifySheet();
    await Bun.sleep(5);
    expect(sent).toEqual([]);
    openOn(c);
    expect(shown()).toEqual(filled);
  });
  test("D8: taken back, everything returns; edited and closed, the edit stays", async () => {
    const c = newCard();
    openOn(c);
    const filled = await fillAll();
    await send();
    clarify.keepUndoneClarify(sent[0]!.target, sent[0]!.draft, []);
    openOn(c);
    expect(shown()).toEqual(filled);
    type("clarifyNote", "直した");
    clarify.closeClarifySheet();
    openOn(c);
    expect(shown().note).toBe("直した");
    expect(shown().files).toEqual(["blob:1"]);
    expect(freed).toEqual([]);
  });
  test("D9: an answer that arrived clears every question of its round, each file once, and no other round", async () => {
    const c = newCard(3);
    const newer = nextRound(c);
    for (const q of [0, 1]) {
      openOn(c, q);
      await attach();
      clarify.closeClarifySheet();
    }
    openOn(newer, 0);
    type("clarifyNote", "新しい世代");
    clarify.closeClarifySheet();
    clarify.dropClarifyRound(snap(c, 2));
    expect(freed.sort()).toEqual(["blob:1", "blob:2"]);
    openOn(newer, 0);
    expect(shown().note).toBe("新しい世代");
  });
  test("D14, D9: the draft of a send that ended is released once, however often it is asked", async () => {
    openOn(newCard());
    await fillAll();
    await send();
    clarify.releaseClarify(sent[0]!.draft);
    clarify.releaseClarify(sent[0]!.draft);
    expect(freed).toEqual(["blob:1"]);
  });
});

describe("the card changes", () => {
  test("D10: gone while the sheet is open: closing keeps nothing, and the same question opens empty", async () => {
    const c = newCard();
    openOn(c);
    await fillAll();
    deck = [];
    clarify.refreshClarifyTarget();
    expect($("clarifySend").disabled).toBe(true);
    clarify.closeClarifySheet();
    expect(freed).toEqual(["blob:1"]);
    openOn(c);
    expect(shown()).toEqual(EMPTY);
  });
  test("D10: back before the sheet closes: it waits as usual", () => {
    const c = newCard();
    openOn(c);
    type("clarifyNote", "戻った");
    deck = [];
    clarify.refreshClarifyTarget();
    deck = [c];
    clarify.refreshClarifyTarget();
    clarify.closeClarifySheet();
    openOn(c);
    expect(shown().note).toBe("戻った");
  });
  test("D10: closing a dead sheet leaves the other questions alone", () => {
    const c = newCard(2);
    openOn(c, 0);
    type("clarifyNote", "問い1");
    clarify.closeClarifySheet();
    openOn(c, 1);
    type("clarifyNote", "問い2");
    deck = [];
    clarify.refreshClarifyTarget();
    clarify.closeClarifySheet();
    openOn(c, 0);
    expect(shown().note).toBe("問い1");
    clarify.closeClarifySheet();
    openOn(c, 1);
    expect(shown()).toEqual(EMPTY);
  });
  test("D11: a new round drops every question of the old one", async () => {
    const c = newCard(2);
    for (const q of [0, 1]) { openOn(c, q); await attach(); clarify.closeClarifySheet(); }
    const newer = nextRound(c);
    sweep([newer]);
    expect(freed.sort()).toEqual(["blob:1", "blob:2"]);
    openOn(newer, 0);
    expect(shown()).toEqual(EMPTY);
    clarify.closeClarifySheet();
    openOn(c, 0);
    expect(shown()).toEqual(EMPTY);
  });
  test("D11: new words for one question drop that question only", () => {
    const c = newCard(2);
    for (const q of [0, 1]) { openOn(c, q); type("clarifyNote", `問い${q + 1}`); clarify.closeClarifySheet(); }
    const reworded = { ...c, questions: [{ ...c.questions[0]!, prompt: "言い直した問い" }, c.questions[1]!] };
    sweep([reworded]);
    openOn(reworded, 0);
    expect(shown()).toEqual(EMPTY);
    clarify.closeClarifySheet();
    openOn(reworded, 1);
    expect(shown().note).toBe("問い2");
  });
  test("D11: opened on new words before any list was read, the old draft does not show and is released", async () => {
    const c = newCard(2);
    openOn(c, 0);
    await attach();
    clarify.closeClarifySheet();
    openOn({ ...c, questions: [{ ...c.questions[0]!, prompt: "言い直した問い" }, c.questions[1]!] }, 0);
    expect(shown()).toEqual(EMPTY);
    expect($("clarifyAttachStatus").textContent).toBe("");
    expect(freed).toEqual(["blob:1"]);
  });
  test("D15: missing once, or from a list with an error, it stays; missing twice, it goes", async () => {
    const c = newCard();
    const other = newCard();
    openOn(c);
    await attach();
    clarify.closeClarifySheet();
    // Not confirmed yet: the first list, a failed source, a demo.
    sweep([other], null);
    // Missing now, but the list before still had it.
    sweep([other], [other, c]);
    openOn(c);
    expect(shown().files).toEqual(["blob:1"]);
    clarify.closeClarifySheet();
    sweep([other], [other]);
    expect(freed).toEqual(["blob:1"]);
    openOn(c);
    expect(shown()).toEqual(EMPTY);
  });
  test("an answer on its way holds the sweep off: taken back, the other question's draft is still there", () => {
    const c = newCard(2);
    openOn(c, 0);
    type("clarifyNote", "先に書いた");
    clarify.closeClarifySheet();
    sweep([], [], [c.id]);
    sweep([nextRound(c)], [], [c.id]);
    openOn(c, 0);
    expect(shown().note).toBe("先に書いた");
  });
  test("I-D3: a draft counts as unsaved only while its card is on the deck", () => {
    const c = newCard();
    openOn(c);
    type("clarifyNote", "x");
    clarify.closeClarifySheet();
    expect(clarify.hasUnsavedClarify()).toBe(true);
    deck = [];
    expect(clarify.hasUnsavedClarify()).toBe(false);
    deck = [c];
    expect(clarify.hasUnsavedClarify()).toBe(true);
    sweep([], []);
    expect(clarify.hasUnsavedClarify()).toBe(false);
  });
});

describe("R36: a newer round (G2) while the old one (G1) is being sent", () => {
  async function sentG1(): Promise<{ g1: Card; g2: Card; filled: ReturnType<typeof shown> }> {
    const g1 = newCard();
    openOn(g1);
    const filled = await fillAll();
    await send();
    return { g1, g2: nextRound(g1), filled };
  }
  async function writeG2(g2: Card): Promise<ReturnType<typeof shown>> {
    openOn(g2);
    type("clarifyNote", "G2 の下書き");
    await attach();
    const now = shown();
    clarify.closeClarifySheet();
    return now;
  }
  test("reading G2 in the list touches neither the words nor the file of the send", async () => {
    const { g2, filled } = await sentG1();
    sweep([g2], [g2]);
    sweep([g2], [g2]);
    expect(freed).toEqual([]);
    expect(sent[0]!.draft.note).toBe(filled.note);
    expect(sent[0]!.draft.files!.items.length).toBe(1);
  });
  test("D12: refused, G1 is shown with its file; G2's own draft is neither shown nor touched", async () => {
    const { g2, filled } = await sentG1();
    const written = await writeG2(g2);
    deck = [g2];
    clarify.openClarifyRecovered(sent[0]!.target, g2, sent[0]!.draft, "changed");
    expect(shown()).toEqual(filled);
    expect(freed).toEqual([]);
    clarify.closeClarifySheet();
    expect(freed).toEqual(["blob:1"]);
    openOn(g2);
    expect(shown()).toEqual(written);
    expect(freed).toEqual(["blob:1"]);
  });
  test("D8: taken back before G2 was read: G2 then opens empty and G1's file is released once", async () => {
    const { g2 } = await sentG1();
    clarify.keepUndoneClarify(sent[0]!.target, sent[0]!.draft, []);
    expect(freed).toEqual([]);
    sweep([g2]);
    expect(freed).toEqual(["blob:1"]);
    openOn(g2);
    expect(shown()).toEqual(EMPTY);
  });
  test("D8: taken back with G2 on the deck: G1 goes at once", async () => {
    const { g1, g2 } = await sentG1();
    clarify.keepUndoneClarify(sent[0]!.target, sent[0]!.draft, [g2]);
    expect(freed).toEqual(["blob:1"]);
    openOn(g1);
    expect(shown()).toEqual(EMPTY);
  });
  test("D8: taken back while G2 has a draft: only G1's file goes, G2 keeps its words and file", async () => {
    const { g2 } = await sentG1();
    const written = await writeG2(g2);
    clarify.keepUndoneClarify(sent[0]!.target, sent[0]!.draft, []);
    expect(freed).toEqual(["blob:1"]);
    openOn(g2);
    expect(shown()).toEqual(written);
  });
  test("D9, D14: G1 arrived, or nobody knows: G2's draft stays", async () => {
    const { g2 } = await sentG1();
    const written = await writeG2(g2);
    clarify.releaseClarify(sent[0]!.draft);
    clarify.dropClarifyRound(sent[0]!.target);
    openOn(g2);
    expect(shown()).toEqual(written);
    expect(freed).toEqual(["blob:1"]);
  });
});
