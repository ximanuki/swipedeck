// Wave 2: i18n core, the comment drawer (chip + text merge, per-card drafts), the unified media card
// and fitCard's lexicon handling — exercised against the dependency-free mini DOM.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { BUILT_IN_QUICK_REPLIES } from "../../src/shared/quick-replies";
import type { Card, MediaAsset } from "../../src/shared/types";
import { installMiniDom, MiniElement, type InstalledDom } from "./helpers/mini-dom";

let dom: InstalledDom;
let i18n: typeof import("../../src/client/i18n");
let drawerMod: typeof import("../../src/client/voice-drawer");
let media: typeof import("../../src/client/media-card");
let cardView: typeof import("../../src/client/card-view");

beforeAll(async () => {
  dom = installMiniDom({ language: "ja-JP" });
  i18n = await import("../../src/client/i18n");
  drawerMod = await import("../../src/client/voice-drawer");
  media = await import("../../src/client/media-card");
  cardView = await import("../../src/client/card-view");
});
afterAll(() => dom.restore());
afterEach(() => {
  i18n.resetLocaleForTests();
  (globalThis as { navigator: { language: string } }).navigator.language = "ja-JP";
  localStorage.removeItem(i18n.LOCALE_STORAGE_KEY);
});

describe("i18n core", () => {
  test("detectLocale: a stored choice wins, then ja* / empty -> ja, anything else -> en", () => {
    expect(i18n.detectLocale("en", "ja-JP")).toBe("en");
    expect(i18n.detectLocale("ja", "en-US")).toBe("ja");
    expect(i18n.detectLocale(null, "ja-JP")).toBe("ja");
    expect(i18n.detectLocale(null, "")).toBe("ja");
    expect(i18n.detectLocale("xx", "fr-FR")).toBe("en");
  });
  test("t(): lookup, {name} interpolation, unknown vars kept, unknown key returns the key", () => {
    expect(i18n.getLocale()).toBe("ja");
    expect(i18n.t("card.session", { title: "設計" })).toBe("セッション: 設計");
    expect(i18n.t("load.queue")).toBe("判断待ちを取得しています…");
    expect(i18n.t("card.session")).toContain("{title}");
    expect(i18n.t("no.such.key")).toBe("no.such.key");
  });
  test("English locale and speechLang follow navigator.language; persisted choice survives reset", () => {
    (globalThis as { navigator: { language: string } }).navigator.language = "en-US";
    i18n.resetLocaleForTests();
    expect(i18n.getLocale()).toBe("en");
    expect(i18n.t("card.session", { title: "Plan" })).toBe("Session: Plan");
    expect(i18n.speechLang()).toBe("en-US");
    i18n.setLocale("ja");
    i18n.resetLocaleForTests();
    expect(i18n.getLocale()).toBe("ja");
    expect(i18n.speechLang()).toBe("ja-JP");
  });
  test("every Japanese key has an English entry", () => {
    // Fallback to JA is a safety net, not the plan: EN must be complete.
    i18n.setLocale("en", { persist: false });
    const missing: string[] = [];
    for (const key of [
      "drawer.title",
      "voice.idle",
      "load.queue",
      "load.failed",
      "lex.whereMemory",
      "media.tapHint",
      "card.session",
      "settings.fontScale",
      "settings.fontScaleSegAria",
      "settings.fontScale.sm",
      "settings.fontScale.md",
      "settings.fontScale.lg",
      "settings.fontScale.xl",
      "settings.mcpGuideTitle",
      "settings.mcpGuideIntro",
      "settings.mcpEndpointLabel",
      "settings.mcpCliLabel",
      "settings.mcpCliNote",
      "settings.mcpHttpJsonLabel",
      "settings.mcpTokenNote",
      "settings.mcpCopy",
      "settings.mcpCopied",
    ]) {
      if (!i18n.hasKey(key)) missing.push(`${key} (not a key)`);
    }
    expect(missing).toEqual([]);
    expect(Object.keys(i18n.EN).sort()).toEqual(Object.keys(i18n.JA).sort());
    expect(i18n.t("load.queue")).toBe("Checking pending asks…");
    expect(i18n.t("settings.fontScale")).toBe("Text size");
    expect([i18n.t("settings.fontScale.sm"), i18n.t("settings.fontScale.md"), i18n.t("settings.fontScale.lg"), i18n.t("settings.fontScale.xl")]).toEqual(["S", "M", "L", "XL"]);
    expect(i18n.t("settings.mcpGuideTitle")).toBe("Connect AI agents (MCP)");
    expect(i18n.t("settings.mcpCopied")).toBe("Copied");
    i18n.setLocale("ja", { persist: false });
    expect(i18n.t("settings.fontScale")).toBe("文字サイズ");
    expect([i18n.t("settings.fontScale.sm"), i18n.t("settings.fontScale.md"), i18n.t("settings.fontScale.lg"), i18n.t("settings.fontScale.xl")]).toEqual(["小", "標準", "大", "特大"]);
    expect(i18n.t("settings.mcpGuideTitle")).toBe("他の AI をつなぐ（MCP）");
    expect(i18n.t("settings.mcpCopied")).toBe("コピーしました");
  });
  test("applyI18n rewrites [data-i18n] text and [data-i18n-placeholder] attributes", () => {
    const root = document.createElement("div");
    const label = document.createElement("span");
    label.setAttribute("data-i18n", "load.queue");
    const input = document.createElement("textarea");
    input.setAttribute("data-i18n-placeholder", "card.session");
    root.append(label, input);
    i18n.setLocale("en", { persist: false });
    i18n.applyI18n(root as unknown as ParentNode);
    expect(label.textContent).toBe("Checking pending asks…");
    expect(input.getAttribute("placeholder")).toBe("Session: {title}");
  });
});

function makeDrawer() {
  const mk = (tag: string) => document.createElement(tag) as unknown as MiniElement;
  const els = {
    backdrop: mk("div"),
    drawer: mk("div"),
    target: mk("div"),
    chips: mk("div"),
    input: mk("textarea"),
    noteSave: mk("button"),
    send: mk("button"),
    close: mk("button"),
  };
  els.backdrop.hidden = true;
  const submits: Array<{ text: string; chips: string[] }> = [];
  const notes: string[] = [];
  const d = new drawerMod.VoiceDrawer(
    els as unknown as import("../../src/client/voice-drawer").DrawerEls,
    (s) => {
      submits.push(s);
    },
    () => {},
    (n) => notes.push(n),
  );
  const chip = (i: number) => els.chips.querySelector(`[data-testid=quick-chip-${i}]`)!;
  const type = (v: string) => {
    els.input.value = v;
    els.input.dispatchEvent(new (globalThis as unknown as { CustomEvent: new (t: string) => Event }).CustomEvent("input") as never);
  };
  return { d, els, submits, notes, chip, type };
}

const someCard = { id: "c1", botName: "alpha", itemNumber: 3, title: "T" } as unknown as Card;

describe("VoiceDrawer", () => {
  test("mergeNote joins chips then text with ' / ' and drops empties", () => {
    expect(drawerMod.mergeNote(["急ぎで"], "  細部だけ  ")).toBe("急ぎで / 細部だけ");
    expect(drawerMod.mergeNote([], "only")).toBe("only");
    expect(drawerMod.mergeNote(["a", "b"], " ")).toBe("a / b");
  });
  test("メモを保存 merges selected chips with the typed text", () => {
    const { d, els, notes, chip, type } = makeDrawer();
    const ui = { note: "" };
    d.open(someCard, ui);
    chip(4).click();
    type("あとで確認");
    els.noteSave.click();
    expect(notes).toEqual([`${BUILT_IN_QUICK_REPLIES[4]!.ja.prompt} / あとで確認`]);
    expect(els.backdrop.hidden).toBe(true);
  });
  test("closing keeps a per-card draft; reopening restores it; submit clears it", () => {
    const { d, els, submits, chip, type } = makeDrawer();
    const ui: { note: string; draftNote?: string; draftChips?: string[] } = { note: "saved" };
    d.open(someCard, ui);
    expect(els.input.value).toBe("saved");
    chip(1).click();
    type("saved + more");
    els.close.click();
    expect(ui.draftNote).toBe("saved + more");
    expect(ui.draftChips).toEqual([BUILT_IN_QUICK_REPLIES[1]!.ja.prompt]);
    expect(ui.note).toBe("saved");

    d.open(someCard, ui);
    expect(els.input.value).toBe("saved + more");
    expect(chip(1).getAttribute("aria-pressed")).toBe("true");
    els.send.click();
    expect(submits).toEqual([{ text: "saved + more", chips: [BUILT_IN_QUICK_REPLIES[1]!.ja.prompt] }]);
    expect(ui.draftNote).toBeUndefined();
    expect(ui.draftChips).toBeUndefined();
  });
  test("closing without changes leaves no draft; saving an emptied memo clears note, chips and draft", () => {
    const { d, els, notes, chip, type } = makeDrawer();
    const ui: { note: string; draftNote?: string; draftChips?: string[] } = { note: "n" };
    d.open(someCard, ui);
    els.close.click();
    expect("draftNote" in ui).toBe(false);
    d.open(someCard, ui);
    chip(0).click();
    chip(0).click();
    type("");
    els.noteSave.click();
    expect(notes).toEqual([""]);
    expect(ui.draftChips).toBeUndefined();
  });
});

const audio: MediaAsset = { id: "m1", kind: "audio", name: "memo.m4a", aspect: 1, url: "/api/media/m1" };
const image: MediaAsset = { id: "m2", kind: "image", name: "shot.png", aspect: 0.5, url: "/api/media/m2" };

describe("media-card (unified)", () => {
  test("single audio: one inline player with toggle / time / enlarge glyph, no whole-box tap target", () => {
    const box = media.renderSingleMedia(audio) as unknown as MiniElement;
    expect(box.classList.contains("cm-single-audio")).toBe(true);
    expect(box.hasAttribute("data-tap")).toBe(false);
    expect(box.hasAttribute("data-media-host")).toBe(true);
    expect(box.querySelectorAll("audio[data-inline-audio]").length).toBe(1);
    const toggle = box.querySelector("[data-testid=card-audio-toggle-0]")!;
    expect(toggle.dataset.act).toBe("inline-audio");
    expect(toggle.hasAttribute("data-tap")).toBe(true);
    expect(box.querySelector("[data-testid=card-audio-time-0]")!.textContent).toBe("00:00");
    const open = box.querySelector("[data-testid=card-media-open-0]")!;
    expect(open.dataset.act).toBe("open-media");
    expect(open.textContent).toBe("");
    expect(open.querySelectorAll("svg").length).toBe(1);
    expect(open.title).toBe("拡大");
    expect(open.getAttribute("aria-label")).toBe(i18n.t("media.openAudio", { name: audio.name }));
  });
  test("toggleInlineAudio plays the host's audio, pauses others, and syncs aria-pressed", () => {
    const root = document.createElement("div") as unknown as MiniElement;
    const strip = media.renderMediaStrip([audio, { ...audio, id: "m3", name: "b.m4a" }]) as unknown as MiniElement;
    root.appendChild(strip);
    const [a0, a1] = root.querySelectorAll("audio[data-inline-audio]");
    const t0 = root.querySelector("[data-testid=card-audio-toggle-0]")!;
    const t1 = root.querySelector("[data-testid=card-audio-toggle-1]")!;
    media.toggleInlineAudio(t0 as unknown as HTMLElement, root as unknown as ParentNode);
    expect(a0!.paused).toBe(false);
    expect(t0.getAttribute("aria-pressed")).toBe("true");
    media.toggleInlineAudio(t1 as unknown as HTMLElement, root as unknown as ParentNode);
    expect(a0!.paused).toBe(true);
    expect(a1!.paused).toBe(false);
    media.toggleInlineAudio(t1 as unknown as HTMLElement, root as unknown as ParentNode);
    expect(a1!.paused).toBe(true);
  });
  test("single image: the whole preview is one keyboard-focusable data-tap open-media target", () => {
    const box = media.renderSingleMedia(image) as unknown as MiniElement;
    expect(box.hasAttribute("data-tap")).toBe(true);
    expect(box.dataset.act).toBe("open-media");
    expect(box.dataset.mediaIdx).toBe("0");
    expect(box.getAttribute("role")).toBe("button");
    expect(box.tabIndex).toBe(0);
    expect(box.classList.contains("portrait")).toBe(true);
    expect(box.querySelectorAll("[data-tap]").length).toBe(0);
    expect(box.querySelector("img")!.src).toBe("/api/media/m2");
  });
  test("renderCardMedia: none -> null, 1 -> single, 2+ -> strip", () => {
    const c = (m: MediaAsset[]) => ({ media: m }) as unknown as Card;
    expect(media.renderCardMedia(c([]))).toBeNull();
    expect((media.renderCardMedia(c([image])) as unknown as MiniElement).getAttribute("data-testid")).toBe("card-media");
    expect((media.renderCardMedia(c([image, audio])) as unknown as MiniElement).getAttribute("data-testid")).toBe("card-media-strip-wrap");
  });
});

describe("fitCard", () => {
  test("never hides lexicon glosses, even when the card overflows", () => {
    const root = document.createElement("div") as unknown as MiniElement;
    const terms = document.createElement("div") as unknown as MiniElement;
    terms.className = "l1-terms";
    const lex = document.createElement("span") as unknown as MiniElement;
    lex.className = "term lex";
    lex.hidden = true; // stale state from an older render
    terms.appendChild(lex);
    const sc = document.createElement("div") as unknown as MiniElement;
    sc.className = "card-scroll";
    root.append(terms, sc);
    root.scrollHeight = 2000;
    root.clientHeight = 500;
    const level = cardView.fitCard(root as unknown as HTMLElement);
    expect(level).toBe(3);
    expect(root.dataset.overflow).toBe("true");
    expect(lex.hidden).toBe(false);
  });
  test("a card that fits stays at density 0", () => {
    const root = document.createElement("div") as unknown as MiniElement;
    root.scrollHeight = 400;
    root.clientHeight = 500;
    expect(cardView.fitCard(root as unknown as HTMLElement)).toBe(0);
    expect(root.dataset.overflow).toBe("false");
  });
});
