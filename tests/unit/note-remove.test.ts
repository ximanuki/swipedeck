// Item #817: an emptied memo is taken off by the button that saves it. No other button does it.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Card } from "../../src/shared/types";
import type { DrawerCardState, DrawerEls, DrawerSubmit } from "../../src/client/voice-drawer";
import { installMiniDom, MiniEvent, type InstalledDom, type MiniElement } from "./helpers/mini-dom";

let dom: InstalledDom;
let i18n: typeof import("../../src/client/i18n");
let drawerMod: typeof import("../../src/client/voice-drawer");
const realFetch = globalThis.fetch;
beforeAll(async () => {
  dom = installMiniDom({ language: "ja-JP" });
  Object.defineProperty(document, "createDocumentFragment", { configurable: true, value: () => document.createElement("div") });
  globalThis.fetch = (async () => Response.json({ ok: true, attachment: { id: "a".repeat(32), name: "a.txt", kind: "text", mime: "text/plain", size: 1 } })) as unknown as typeof fetch;
  i18n = await import("../../src/client/i18n");
  drawerMod = await import("../../src/client/voice-drawer");
});
afterAll(() => { globalThis.fetch = realFetch; i18n.resetLocaleForTests(); dom.restore(); });
beforeEach(() => { i18n.setLocale("ja", { persist: false }); document.body.replaceChildren(); });

const card = { id: "c1", botName: "alpha", itemNumber: 3, title: "T", questions: [] } as unknown as Card;
const SAVE = ["メモとして添える", "決定に添えるメモとして保存"];
const REMOVE = ["メモを外す", "保存済みのメモを外す"];

function rig(note: string) {
  const mk = (tag: string, id = "") => {
    const el = document.createElement(tag);
    el.id = id;
    document.body.append(el);
    return el as unknown as MiniElement;
  };
  const els = {
    backdrop: mk("div"), drawer: mk("div"), target: mk("div"), chips: mk("div"), input: mk("textarea"), noteSave: mk("button", "noteSave"),
    noteAttachmentHint: mk("p", "noteAttachmentHint"), send: mk("button"), close: mk("button"),
    attachBtn: mk("label"), attachInput: mk("input"), staging: mk("div"), attachStatus: mk("p"),
  };
  els.noteSave.setAttribute("data-i18n", "drawer.saveNote");
  els.noteSave.setAttribute("data-i18n-aria", "drawer.saveNoteAria");
  els.backdrop.hidden = true;
  const sent: DrawerSubmit[] = [];
  const saves: string[] = [];
  const ui: DrawerCardState = { note };
  // As main.ts does it: the saved text becomes the memo of the card the drawer was opened on.
  const d = new drawerMod.VoiceDrawer(els as unknown as DrawerEls, (s) => { sent.push(s); }, () => {}, (text) => { saves.push(text); ui.note = text; });
  return {
    d, els, ui, sent, saves,
    label: () => [els.noteSave.textContent, els.noteSave.getAttribute("aria-label")],
    type: (v: string) => { els.input.value = v; els.input.dispatchEvent(new MiniEvent("input") as never); },
    chip: () => els.chips.querySelector("[data-testid=quick-chip-0]")!,
    attach: async () => {
      (els.attachInput as unknown as { files: File[] }).files = [new File(["x"], "a.txt", { type: "text/plain" })];
      els.attachInput.dispatchEvent(new MiniEvent("change") as never);
      await Bun.sleep(5);
    },
  };
}

describe("what pressing the memo button does", () => {
  test("N1: a saved memo, now empty, is taken off and leaves no draft", () => {
    const { d, els, ui, saves, type } = rig("残すメモ");
    d.open(card, ui);
    type("");
    els.noteSave.click();
    expect(saves).toEqual([""]);
    expect(ui).toEqual({ note: "" });
    expect(d.isOpen).toBe(false);
  });
  test("N1: spaces and line breaks alone count as empty", () => {
    const { d, els, ui, saves, type, label } = rig("残すメモ");
    d.open(card, ui);
    type(" \n　\n ");
    expect(label()).toEqual(REMOVE);
    els.noteSave.click();
    expect(saves).toEqual([""]);
  });
  test("N2: without a saved memo nothing is taken off, and the words never say so", () => {
    const { d, els, ui, saves, type, label } = rig("");
    d.open(card, ui);
    for (const text of ["", "a", "", "  "]) { type(text); expect(label()).toEqual(SAVE); }
    els.noteSave.click();
    expect(saves).toEqual([""]);
    expect(d.isOpen).toBe(false);
  });
  test("N4: a quick reply alone is saved in full", () => {
    const { d, els, ui, saves, type, chip, label } = rig("残すメモ");
    d.open(card, ui);
    type("");
    chip().click();
    expect(label()).toEqual(SAVE);
    els.noteSave.click();
    expect(saves[0]!.length).toBeGreaterThan(0);
  });
  test("N5: with a file the button is off and the saved memo stays", async () => {
    const { d, els, ui, saves, type, attach, label } = rig("残すメモ");
    d.open(card, ui);
    type("");
    await attach();
    expect(label()).toEqual(SAVE);
    expect(els.noteSave.disabled).toBe(true);
    expect(els.noteAttachmentHint.textContent).toBe(i18n.JA["drawer.noteAttachmentHint"]);
    els.noteSave.click();
    expect(saves).toEqual([]);
    expect(ui.note).toBe("残すメモ");
  });
  test("N6: once the card is gone the button is off and nothing changes", () => {
    const { d, els, ui, saves, type, label } = rig("残すメモ");
    d.open(card, ui);
    type("");
    d.setTargetStatus("gone");
    expect(label()).toEqual(REMOVE);
    expect(els.noteSave.disabled).toBe(true);
    els.noteSave.click();
    expect(saves).toEqual([]);
    expect(ui.note).toBe("残すメモ");
  });
  test("I-N2, I-N3: emptied and closed, the memo stays; opened again, the button offers to take it off", () => {
    const { d, els, ui, saves, type, label } = rig("残すメモ");
    d.open(card, ui);
    type("");
    els.close.click();
    expect(ui.note).toBe("残すメモ");
    d.open(card, ui);
    expect(els.input.value).toBe("");
    expect(label()).toEqual(REMOVE);
    els.noteSave.click();
    expect(saves).toEqual([""]);
  });
  test("I-N4: an empty comment is not sent by button or by keyboard", () => {
    const { d, els, ui, sent, type } = rig("残すメモ");
    d.open(card, ui);
    type(" \n");
    expect(els.send.disabled).toBe(true);
    els.send.click();
    els.input.dispatchEvent(Object.assign(new MiniEvent("keydown", { bubbles: true, key: "Enter" }), { metaKey: true }) as never);
    expect(sent).toEqual([]);
    expect(d.isOpen).toBe(true);
  });
  test("I-N5: no memo button while answering one question in words", () => {
    const { d, els } = rig("");
    const snap = { cardId: "c1", source: "live", bot: "alpha", itemNumber: 3, title: "T", question: { index: 0, total: 2, prompt: "Q" } } as const;
    d.open(snap, { note: "" }, { answer: { final: false } });
    expect(els.noteSave.hidden).toBe(true);
  });
});

describe("the words of the memo button follow every change at once (I-N7)", () => {
  test("typing, a quick reply, a file, the language, closing and opening", async () => {
    const { d, els, ui, type, chip, attach, label } = rig("残すメモ");
    d.open(card, ui);
    expect(label()).toEqual(SAVE);
    type("");
    expect(label()).toEqual(REMOVE);
    type("あ");
    expect(label()).toEqual(SAVE);
    type("");
    expect(label()).toEqual(REMOVE);
    type("  \n");
    expect(label()).toEqual(REMOVE);
    chip().click();
    expect(label()).toEqual(SAVE);
    chip().click();
    expect(label()).toEqual(REMOVE);
    await attach();
    expect(label()).toEqual(SAVE);
    els.staging.querySelector("[data-testid=staged-remove]")!.click();
    expect(label()).toEqual(REMOVE);
    // setLocale rewrites every [data-i18n] first and tells the drawer after: right both before and after that.
    i18n.setLocale("en", { persist: false });
    expect(label()).toEqual(["Remove note", "Remove saved note"]);
    d.refreshLocale();
    expect(label()).toEqual(["Remove note", "Remove saved note"]);
    type("a");
    expect(label()).toEqual(["Attach as note", "Save as a note attached to the decision"]);
    i18n.setLocale("ja", { persist: false });
    expect(label()).toEqual(SAVE);
    d.refreshLocale();
    expect(label()).toEqual(SAVE);
    type("");
    els.close.click();
    d.open(card, ui);
    expect(label()).toEqual(REMOVE);
  });
});

test("only a memo that was there is reported as removed (main.ts)", () => {
  const main = readFileSync(new URL("../../src/client/main.ts", import.meta.url), "utf8");
  const save = main.slice(main.indexOf("const had = !!uiOf(card).note.trim();"), main.indexOf('t("note.cleared")'));
  expect(save).toContain('if (uiOf(card).note) showMessage(t("note.saved")');
  expect(save.trimEnd().endsWith("else if (had) showMessage(")).toBe(true);
});
