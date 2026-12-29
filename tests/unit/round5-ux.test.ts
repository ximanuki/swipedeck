import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Card } from "../../src/shared/types";
import { clarifyRow } from "../../src/shared/clarify-reasons";
import { GenericInbox } from "../../src/server/inbox";
import { disconnectHorizontalEdgeFades } from "../../src/client/scroll-edge-fade";
import type { DrawerEls, DrawerSubmit } from "../../src/client/voice-drawer";
import { installMiniDom, MiniEvent, type InstalledDom } from "./helpers/mini-dom";

function makeSampleCard(): Card {
  const box = new GenericInbox({ storePath: null, register: () => null });
  const { ask } = box.create({
    agent: "Forge",
    title: "ショートカット送信テスト",
    questions: [
      {
        prompt: "この内容で進めてよいですか？",
        recommended: 0,
        options: [{ label: "進める" }, { label: "止める" }],
      },
    ],
  });
  return { ...box.card(ask.id)!, eventId: "evt-42" };
}
const SAMPLE_CARD: Card = makeSampleCard();

function keyEvent(init: { key: string; metaKey?: boolean; ctrlKey?: boolean; isComposing?: boolean; keyCode?: number; repeat?: boolean }): MiniEvent {
  const ev = new MiniEvent("keydown", { bubbles: true, key: init.key });
  Object.assign(ev, {
    metaKey: !!init.metaKey,
    ctrlKey: !!init.ctrlKey,
    isComposing: !!init.isComposing,
    keyCode: init.keyCode ?? 13,
    repeat: !!init.repeat,
  });
  return ev;
}

function makeEl(doc: Document, tag: string, id?: string, cls?: string): HTMLElement {
  const el = doc.createElement(tag);
  if (id) el.id = id;
  if (cls) el.className = cls;
  return el;
}

describe("Round 5 Part B: Cmd+Enter / Ctrl+Enter submit shortcuts", () => {
  let dom: InstalledDom;
  let drawerMod: typeof import("../../src/client/voice-drawer");
  let clarifyMod: typeof import("../../src/client/sheets/clarify");
  let targetMod: typeof import("../../src/client/target");

  beforeAll(async () => {
    dom = installMiniDom({ language: "ja-JP" });
    drawerMod = await import("../../src/client/voice-drawer");
    clarifyMod = await import("../../src/client/sheets/clarify");
    targetMod = await import("../../src/client/target");
  });

  afterAll(() => {
    // The sheet watches its chip row for as long as the page lives: let go of it with the page.
    disconnectHorizontalEdgeFades(document.body);
    dom.restore();
  });

  test("VoiceDrawer submits via Meta+Enter / Ctrl+Enter in comment, chip, and answer modes; respects IME, stale, empty, and custom-chip guards", () => {
    const doc = document;
    const backdrop = makeEl(doc, "div", "drawerBackdrop");
    backdrop.hidden = true;
    const drawerEl = makeEl(doc, "section", "drawer");
    const title = makeEl(doc, "h2", "drawerTitle");
    const target = makeEl(doc, "p", "drawerTarget");
    const stale = makeEl(doc, "div", "drawerStale");
    stale.hidden = true;
    const chips = makeEl(doc, "div", "drawerChips");
    const label = makeEl(doc, "label", undefined, "dr-label");
    const input = makeEl(doc, "textarea", "commentInput") as HTMLTextAreaElement;
    const voiceBtn = makeEl(doc, "button", "voiceBtn") as HTMLButtonElement;
    const voiceText = makeEl(doc, "span", "voiceBtnText");
    voiceBtn.appendChild(voiceText);
    const voiceStatus = makeEl(doc, "span", "voiceStatus");
    const noteSave = makeEl(doc, "button", "noteSave") as HTMLButtonElement;
    const noteClear = makeEl(doc, "button", "noteClear") as HTMLButtonElement;
    const send = makeEl(doc, "button", "commentSend") as HTMLButtonElement;
    const close = makeEl(doc, "button", "drawerClose") as HTMLButtonElement;
    drawerEl.append(title, target, stale, chips, label, input, voiceBtn, voiceStatus, noteSave, noteClear, send, close);
    backdrop.appendChild(drawerEl);
    doc.body.appendChild(backdrop);

    const els: DrawerEls = { backdrop, drawer: drawerEl, target, chips, input, voiceBtn, voiceText, voiceStatus, noteSave, noteClear, send, close, stale, title, label };
    const submitted: DrawerSubmit[] = [];
    const drawer = new drawerMod.VoiceDrawer(els, (s) => { submitted.push(s); }, () => {}, undefined, undefined, null);

    // 1. Empty guard
    drawer.open(SAMPLE_CARD);
    input.dispatchEvent(keyEvent({ key: "Enter", metaKey: true }) as unknown as Event);
    expect(submitted.length).toBe(0);

    // 2. IME composing, keyCode 229, and repeat guards
    input.value = "変換中テスト";
    input.dispatchEvent(new MiniEvent("input") as unknown as Event);
    input.dispatchEvent(keyEvent({ key: "Enter", metaKey: true, isComposing: true }) as unknown as Event);
    input.dispatchEvent(keyEvent({ key: "Enter", ctrlKey: true, keyCode: 229 }) as unknown as Event);
    input.dispatchEvent(keyEvent({ key: "Enter", metaKey: true, repeat: true }) as unknown as Event);
    expect(submitted.length).toBe(0);

    // 3. Meta+Enter submits exactly once (stopPropagation prevents double fire on drawer)
    input.dispatchEvent(keyEvent({ key: "Enter", metaKey: true }) as unknown as Event);
    expect(submitted).toEqual([{ text: "変換中テスト", chips: [] }]);
    expect(drawer.isOpen).toBe(false);

    // 4. Ctrl+Enter in per-question answer mode
    const multiCard: Card = {
      ...SAMPLE_CARD,
      questions: [
        SAMPLE_CARD.questions[0]!,
        { ...SAMPLE_CARD.questions[0]!, index: 1, prompt: "2問目" },
      ],
    };
    const snap = targetMod.withQuestion(targetMod.snapshotOf(multiCard), multiCard, 0);
    drawer.open(snap, "", { answer: { final: true } });
    expect(drawer.mode).toBe("answer");
    input.value = "回答モード送信";
    input.dispatchEvent(new MiniEvent("input") as unknown as Event);
    input.dispatchEvent(keyEvent({ key: "Enter", ctrlKey: true }) as unknown as Event);
    expect(submitted.length).toBe(2);
    expect(submitted[1]).toEqual({ text: "回答モード送信", chips: [] });

    // 5. Quick chip selected -> Meta+Enter directly on chip button inside drawer submits
    drawer.open(SAMPLE_CARD);
    const chip0 = chips.querySelector<HTMLButtonElement>('[data-testid="quick-chip-0"]')!;
    chip0.dispatchEvent(new MiniEvent("click", { bubbles: true, detail: 0 }) as unknown as Event);
    chip0.dispatchEvent(keyEvent({ key: "Enter", metaKey: true }) as unknown as Event);
    expect(submitted.length).toBe(3);
    expect(submitted[2]!.chips.length).toBe(1);

    // 6. Stale target blocks Meta+Enter submit
    drawer.open(SAMPLE_CARD);
    input.value = "古いターゲット";
    input.dispatchEvent(new MiniEvent("input") as unknown as Event);
    drawer.setTargetStatus("changed");
    input.dispatchEvent(keyEvent({ key: "Enter", metaKey: true }) as unknown as Event);
    expect(submitted.length).toBe(3);
    expect(drawer.isOpen).toBe(true);

    // 7. Meta+Enter in the form of a quick reply saves that one and never submits the comment drawer
    drawer.setTargetStatus("live");
    const addBtn = chips.querySelector<HTMLButtonElement>('[data-testid="prompt-add"]')!;
    addBtn.dispatchEvent(new MiniEvent("click", { bubbles: true, detail: 0 }) as unknown as Event);
    const customInp = chips.querySelector<HTMLTextAreaElement>('[data-testid="prompt-text-input"]')!;
    customInp.value = "定型テスト";
    customInp.dispatchEvent(keyEvent({ key: "Enter", metaKey: true }) as unknown as Event);
    expect(submitted.length).toBe(3);
    expect(drawer.isOpen).toBe(true);
  });

  function setupClarify() {
    const doc = document;
    Object.defineProperty(doc, "createDocumentFragment", { configurable: true, value: () => doc.createElement("div") });
    const openBtn = makeEl(doc, "button", "openClarify");
    const backdrop = makeEl(doc, "div", "clarifyBackdrop");
    backdrop.hidden = true;
    const sheet = makeEl(doc, "section", "clarifySheet");
    const head = makeEl(doc, "header", undefined, "dr-head");
    const title = makeEl(doc, "h2", "clarifyTitle");
    const close = makeEl(doc, "button", "clarifyClose");
    head.append(title, close);
    const body = makeEl(doc, "div", "clarifyBody");
    const target = makeEl(doc, "p", "clarifyTarget");
    const stale = makeEl(doc, "div", "clarifyStale");
    stale.hidden = true;
    const count = makeEl(doc, "span", "clarifyCount");
    const reasons = makeEl(doc, "div", "clarifyReasons");
    const visualPick = makeEl(doc, "section", "visualPick");
    visualPick.append(makeEl(doc, "div", "visualChips"), makeEl(doc, "p", "visualNote"));
    const termPick = makeEl(doc, "section", "termPick");
    termPick.hidden = true;
    const termChips = makeEl(doc, "div", "termChips");
    const termInput = makeEl(doc, "input", "termInput");
    const termAdd = makeEl(doc, "button", "termAdd");
    termPick.append(termChips, termInput, termAdd);
    const chipsFrame = makeEl(doc, "div", "clarifyPrompts");
    body.append(makeEl(doc, "div", "clarifyStaging"), makeEl(doc, "p", "clarifyAttachStatus"),
      makeEl(doc, "label", "clarifyAttach"), makeEl(doc, "input", "clarifyAttachInput"));
    const note = makeEl(doc, "textarea", "clarifyNote") as HTMLTextAreaElement;
    const voiceBtn = makeEl(doc, "button", "clarifyVoiceBtn") as HTMLButtonElement;
    const voiceText = makeEl(doc, "span", "clarifyVoiceBtnText");
    voiceBtn.appendChild(voiceText);
    const voiceStatus = makeEl(doc, "span", "clarifyVoiceStatus");
    const panel = makeEl(doc, "div", "clarifyPanel");
    panel.append(termPick, visualPick);
    reasons.append(panel);
    body.append(target, count, stale, reasons, chipsFrame, note, voiceBtn, voiceStatus);
    const sendBtn = makeEl(doc, "button", "clarifySend") as HTMLButtonElement;
    sendBtn.disabled = true;
    const preview = makeEl(doc, "p", "clarifyPreview");
    preview.append(makeEl(doc, "b", "clarifyPreviewLabel"), makeEl(doc, "span", "clarifyPreviewText"));
    sheet.append(head, body, preview, sendBtn);
    backdrop.appendChild(sheet);
    doc.body.append(openBtn, backdrop);

    let lastDraft: import("../../src/client/sheets/clarify").ClarifyDraft;
    const sent: Array<{ reason: string; note?: string }> = [];
    clarifyMod.initClarifySheet({
      current: () => SAMPLE_CARD,
      isBusy: () => false,
      knownWords: () => [],
      stepOf: () => 0,
      closeViewer: () => {},
      status: () => "live",
      send: (_snap, payload, _title, draft) => {
        lastDraft = draft;
        sent.push({ reason: payload.reason, note: payload.note });
        return true;
      },
    });

    return { note, reasons, sent, draft: () => lastDraft };
  }

  test("Clarify sheet #clarifyNote submits via Meta+Enter / Ctrl+Enter when enabled and respects IME guard", () => {
    const { note, reasons, sent, draft } = setupClarify();
    clarifyMod.openClarify();
    // No reason picked -> disabled -> Meta+Enter does not send
    note.value = "理由なし";
    note.dispatchEvent(new MiniEvent("input") as unknown as Event);
    note.dispatchEvent(keyEvent({ key: "Enter", metaKey: true }) as unknown as Event);
    expect(sent.length).toBe(0);

    // One reason brings its own example for the note; without it the usual one comes back.
    const remix = reasons.querySelector<HTMLButtonElement>('[data-testid="clarify-reason-remix"]')!;
    const usual = note.placeholder;
    for (const want of [clarifyRow("remix").ja.noteExample!, usual]) {
      remix.dispatchEvent(new MiniEvent("click", { bubbles: true, detail: 0 }) as unknown as Event);
      expect(note.placeholder).toBe(want);
    }

    // Pick a reason -> IME composing and repeat blocked, then Meta+Enter sends cleanly
    const reasonBtn = reasons.querySelector<HTMLButtonElement>('[data-testid="clarify-reason-reframe"]')!;
    reasonBtn.dispatchEvent(new MiniEvent("click", { bubbles: true, detail: 0 }) as unknown as Event);
    note.dispatchEvent(keyEvent({ key: "Enter", metaKey: true, isComposing: true }) as unknown as Event);
    note.dispatchEvent(keyEvent({ key: "Enter", ctrlKey: true, keyCode: 229 }) as unknown as Event);
    note.dispatchEvent(keyEvent({ key: "Enter", metaKey: true, repeat: true }) as unknown as Event);
    expect(sent.length).toBe(0);

    note.dispatchEvent(new MiniEvent("pointerdown", { bubbles: true }) as unknown as Event);
    note.dispatchEvent(keyEvent({ key: "Enter", metaKey: true }) as unknown as Event);
    expect(sent).toEqual([{ reason: "context", note: "理由なし" }]);

    // Reopen and verify Ctrl+Enter also sends
    clarifyMod.openClarify();
    reasons.querySelector<HTMLButtonElement>('[data-testid="clarify-reason-consequence"]')!.dispatchEvent(new MiniEvent("click", { bubbles: true, detail: 0 }) as unknown as Event);
    note.value = "Ctrl送信テスト";
    note.dispatchEvent(new MiniEvent("input") as unknown as Event);
    note.dispatchEvent(new MiniEvent("pointerdown", { bubbles: true }) as unknown as Event);
    note.dispatchEvent(keyEvent({ key: "Enter", ctrlKey: true }) as unknown as Event);
    expect(sent.length).toBe(2);
    expect(sent[1]).toEqual({ reason: "consequence", note: "Ctrl送信テスト" });
    expect(draft()).toMatchObject({ note: "Ctrl送信テスト", reasons: ["consequence"], attachments: [] });
  });

  test("Undo restores the selected reasons, visual choice, words, note and file on the original ask", () => {
    if (!document.getElementById("clarifySheet")) setupClarify();
    const target = targetMod.snapshotOf(SAMPLE_CARD);
    clarifyMod.keepUndoneClarify(target, {
      reasons: ["visual", "term"], visualStyle: "prototype", words: ["OIDC"], note: "例を見たい",
      attachments: [{ id: "a".repeat(32), name: "screen.png", kind: "image", size: 50, mime: "image/png" }],
    });
    clarifyMod.openClarify();
    expect((document.getElementById("clarifyNote") as HTMLTextAreaElement).value).toBe("例を見たい");
    for (const id of ["clarify-reason-visual", "clarify-reason-term", "clarify-visual-prototype"]) {
      expect(document.querySelector('[data-testid="' + id + '"]')?.getAttribute("aria-checked")).toBe("true");
    }
    expect(document.getElementById("termChips")!.querySelector('[data-word="OIDC"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(document.getElementById("clarifyStaging")!.querySelector(".staged-thumb")?.getAttribute("alt") ??
      (document.querySelector(".staged-thumb") as HTMLImageElement).alt).toBe("screen.png");
    clarifyMod.closeClarifySheet();
  });
});
