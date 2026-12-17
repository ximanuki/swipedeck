// #446: Utility row swap on phone cards — 複数選択 on the left, 原文 on the right.
// Verifies DOM / keyboard tab order across link-rich & linkless cards, single & multi modes,
// evidence disclosure, and phone <-> desktop fitCard transitions, plus CSS invariants.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GenericInbox } from "../../src/server/inbox";
import type { Card } from "../../src/shared/types";
import { installMiniDom, type InstalledDom } from "./helpers/mini-dom";

let dom: InstalledDom;
let cardView: typeof import("../../src/client/card-view");
const savedMatchMedia = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");

function setPhoneViewport(phone: boolean): void {
  Object.defineProperty(globalThis, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: phone ? query === "(max-width: 899px)" || query === "(orientation: portrait)" : false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
}

function makeCard(opts: { links?: Array<{ url: string; title?: string }>; terms?: boolean } = {}): Card {
  const box = new GenericInbox({ storePath: null, register: () => null });
  const { ask } = box.create({
    agent: "Lumen",
    title: "設問カード",
    question: "この案で進めますか？",
    body: opts.terms
      ? "進める案を比べています。\n用語: スプリント＝短い開発期間"
      : "進める案を比べています。",
    links: opts.links,
    options: [{ label: "A案で進める" }, { label: "B案にする" }, { label: "保留する" }],
  });
  return box.card(ask.id)!;
}

function toolActs(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>(".decision-tools button")].map((b) => b.dataset.act ?? "");
}

describe("utility row swap (#446)", () => {
  beforeAll(async () => {
    dom = installMiniDom();
    cardView = await import("../../src/client/card-view");
  });

  afterEach(() => {
    document.documentElement.removeAttribute("data-design");
    if (savedMatchMedia) Object.defineProperty(globalThis, "matchMedia", savedMatchMedia);
    else delete (globalThis as Record<string, unknown>).matchMedia;
  });

  afterAll(() => {
    dom.restore();
  });

  test("phone render places 複数選択 first and 原文 last for both link-rich and linkless cards", () => {
    setPhoneViewport(true);
    for (const hasLink of [true, false]) {
      const card = makeCard(
        hasLink ? { links: [{ url: "https://example.test/estimate/index.html", title: "" }] } : {},
      );
      const root = document.createElement("article");
      root.id = "card";
      cardView.renderCardContent(root, card, cardView.newCardUi(), { index: 1, total: 2 });
      expect(toolActs(root)).toEqual(["toggle-multi", "original"]);
      expect(Boolean(root.querySelector(".card-link-pill"))).toBe(hasLink);
    }
  });

  test("phone multi-select keeps 複数選択 first, badge middle, 原文 last", () => {
    setPhoneViewport(true);
    const card = makeCard();
    const ui = cardView.newCardUi();
    ui.multiOn = [true];
    const root = document.createElement("article");
    root.id = "card";
    cardView.renderCardContent(root, card, ui, { index: 1, total: 1 });
    const tools = root.querySelector<HTMLElement>(".decision-tools")!;
    const classes = [...tools.children].map((c) => c.getAttribute("data-testid") ?? "");
    expect(classes).toEqual(["opts-multi-toggle", "opts-multi-badge", "card-original-btn"]);
  });

  test("phone with design evidence disclosure keeps 複数選択 -> evidence -> 原文", () => {
    setPhoneViewport(true);
    document.documentElement.setAttribute("data-design", "mist");
    const card = makeCard({ terms: true });
    card.layers.terms = [{ word: "スプリント", note: "短い開発期間" }];
    const root = document.createElement("article");
    root.id = "card";
    cardView.renderCardContent(root, card, cardView.newCardUi(), { index: 1, total: 1 });
    expect(toolActs(root)).toEqual(["toggle-multi", "evidence", "original"]);
  });

  test("fitCard restores desktop order and re-applies phone order on resize", () => {
    setPhoneViewport(true);
    const card = makeCard();
    const ui = cardView.newCardUi();
    ui.multiOn = [true];
    const root = document.createElement("article");
    root.id = "card";
    cardView.renderCardContent(root, card, ui, { index: 1, total: 1 });
    expect(toolActs(root)).toEqual(["toggle-multi", "original"]);

    // Switch to desktop: 原文 returns to .head-actions, 複数選択 moves after badge
    setPhoneViewport(false);
    cardView.fitCard(root);
    expect(root.querySelector(".head-actions [data-act=original]")).not.toBeNull();
    const desktopIds = [...root.querySelector<HTMLElement>(".decision-tools")!.children].map(
      (c) => c.getAttribute("data-testid") ?? "",
    );
    expect(desktopIds).toEqual(["opts-multi-badge", "opts-multi-toggle"]);

    // Switch back to phone: 複数選択 first, badge middle, 原文 last
    setPhoneViewport(true);
    cardView.fitCard(root);
    const phoneIds = [...root.querySelector<HTMLElement>(".decision-tools")!.children].map(
      (c) => c.getAttribute("data-testid") ?? "",
    );
    expect(phoneIds).toEqual(["opts-multi-toggle", "opts-multi-badge", "card-original-btn"]);
  });

  test("CSS keeps swapped flex order, >=44px hit boxes and transparent tap highlights", () => {
    const css = readFileSync(resolve(import.meta.dir, "../../src/client/styles/51-integrated-polish.css"), "utf8");
    expect(css).toMatch(/\.decision-tools \.opts-multi-pill\s*\{[^}]*order:\s*1;[^}]*-webkit-tap-highlight-color:\s*transparent;/s);
    expect(css).toMatch(/\.decision-tools \.pill-act\[data-act="original"\]\s*\{[^}]*order:\s*4;[^}]*margin:\s*0 0 0 auto;[^}]*-webkit-tap-highlight-color:\s*transparent;/s);
    expect(css).toMatch(/\.decision-tools \.opts-multi-pill::before\s*\{[^}]*height:\s*44px;/s);
    expect(css).toMatch(/\.decision-tools \.pill-act\[data-act="original"\]::after\s*\{[^}]*height:\s*44px;/s);
  });
});
