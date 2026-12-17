import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HistoryRecord } from "../../src/shared/types";
import { installMiniDom, MiniElement, type InstalledDom } from "./helpers/mini-dom";
import { ROOT } from "./helpers/client-source";

let dom: InstalledDom;
let mobile: typeof import("../../src/client/sheets/mobile");
let historyMod: typeof import("../../src/client/sheets/history");
let avatarsMod: typeof import("../../src/client/avatars");
let deckViewMod: typeof import("../../src/client/deck-view");
let stateMod: typeof import("../../src/client/state");
let i18n: typeof import("../../src/client/i18n");

const SAMPLE_HISTORY: HistoryRecord[] = [
  {
    id: "h1",
    cardId: "inbox:ask-1",
    source: "inbox",
    agent: "AtlasBot",
    itemNumber: 101,
    title: "デプロイ承認",
    kind: "decide",
    summary: "段階ロールアウトで進める",
    answeredAt: 1_770_000_000_000,
  },
  {
    id: "h2",
    cardId: "inbox:ask-2",
    source: "inbox",
    agent: "BorealBot",
    itemNumber: 202,
    title: "テーマ配色チェック",
    kind: "comment",
    summary: "コントラスト確認OK",
    answeredAt: 1_770_000_060_000,
  },
  {
    id: "h3",
    cardId: "inbox:ask-3",
    source: "orca",
    agent: "atlasbot",
    itemNumber: 102,
    title: "ログ監視アラート設定",
    kind: "clarify",
    summary: "閾値の根拠を教えて",
    answeredAt: 1_770_000_120_000,
  },
];

beforeAll(async () => {
  dom = installMiniDom({ language: "ja-JP" });
  i18n = await import("../../src/client/i18n");
  mobile = await import("../../src/client/sheets/mobile");
  avatarsMod = await import("../../src/client/avatars");
  historyMod = await import("../../src/client/sheets/history");
  deckViewMod = await import("../../src/client/deck-view");
  stateMod = await import("../../src/client/state");
});

afterAll(() => dom.restore());

afterEach(() => {
  i18n.setLocale("ja", { persist: false });
  avatarsMod.setAgentOverrides({});
});

describe("classifyScrollTopPull & shouldDismiss", () => {
  test("classifies pending, scroll, and downward pull accurately", () => {
    expect(mobile.classifyScrollTopPull(0, 0, 0)).toBe("pending");
    expect(mobile.classifyScrollTopPull(3, 6, 0)).toBe("pending"); // hypot < 8
    expect(mobile.classifyScrollTopPull(0, -14, 0)).toBe("scroll"); // upward drag
    expect(mobile.classifyScrollTopPull(20, 14, 0)).toBe("scroll"); // horizontal / diagonal
    expect(mobile.classifyScrollTopPull(11, 12, 0)).toBe("scroll"); // |dx| > dy * 0.85
    expect(mobile.classifyScrollTopPull(0, 24, 2)).toBe("scroll"); // scrolled past top
    expect(mobile.classifyScrollTopPull(0, 24, 150)).toBe("scroll");
    expect(mobile.classifyScrollTopPull(0, 12, 0)).toBe("pull");
    expect(mobile.classifyScrollTopPull(4, 12, 1)).toBe("pull"); // within 1px tolerance
    expect(mobile.classifyScrollTopPull(-6, 18, 0)).toBe("pull");
    expect(mobile.classifyScrollTopPull(Number.NaN, 20, 0)).toBe("scroll");
  });

  test("shouldDismiss respects distance and velocity thresholds", () => {
    expect(mobile.shouldDismiss(0, 100, 500)).toBe(false);
    expect(mobile.shouldDismiss(40, 20, 500)).toBe(false); // below flick min distance 42
    expect(mobile.shouldDismiss(50, 300, 500)).toBe(false); // slow & short
    expect(mobile.shouldDismiss(60, 50, 500)).toBe(true); // fast flick (> 0.6 px/ms)
    expect(mobile.shouldDismiss(124, 800, 700)).toBe(true); // hits cap 124
    expect(mobile.shouldDismiss(66, 800, 200)).toBe(true); // hits floor 66
  });
});

describe("matchesHistoryBot & filterHistory bot scoping", () => {
  test("matchesHistoryBot compares normalized agent keys safely", () => {
    expect(historyMod.matchesHistoryBot({ agent: "AtlasBot" }, null)).toBe(true);
    expect(historyMod.matchesHistoryBot({ agent: "AtlasBot" }, undefined)).toBe(true);
    expect(historyMod.matchesHistoryBot({ agent: "AtlasBot" }, "   ")).toBe(true);
    expect(historyMod.matchesHistoryBot({ agent: "AtlasBot" }, "AtlasBot")).toBe(true);
    expect(historyMod.matchesHistoryBot({ agent: "atlasbot" }, " AtlasBot ")).toBe(true);
    expect(historyMod.matchesHistoryBot({ agent: "BorealBot" }, "AtlasBot")).toBe(false);
    expect(historyMod.matchesHistoryBot({ agent: "" }, "AtlasBot")).toBe(false);
  });

  test("filterHistory scopes by bot and applies search query inside that bot", () => {
    expect(historyMod.filterHistory(SAMPLE_HISTORY, "").map((r) => r.id)).toEqual(["h1", "h2", "h3"]);
    expect(historyMod.filterHistory(SAMPLE_HISTORY, "", "AtlasBot").map((r) => r.id)).toEqual(["h1", "h3"]);
    expect(historyMod.filterHistory(SAMPLE_HISTORY, "", "BorealBot").map((r) => r.id)).toEqual(["h2"]);
    expect(historyMod.filterHistory(SAMPLE_HISTORY, "", "CedarBot")).toEqual([]);
    // Search inside filtered bot
    expect(historyMod.filterHistory(SAMPLE_HISTORY, "アラート", "AtlasBot").map((r) => r.id)).toEqual(["h3"]);
    expect(historyMod.filterHistory(SAMPLE_HISTORY, "テーマ配色", "AtlasBot")).toEqual([]);
    expect(historyMod.filterHistory(SAMPLE_HISTORY, "テーマ配色", null).map((r) => r.id)).toEqual(["h2"]);
  });

  test("filterHistory matches customized display name while keeping bot key isolation", () => {
    avatarsMod.setAgentOverrides({
      atlasbot: { displayName: "リリース担当" },
    });
    expect(historyMod.filterHistory(SAMPLE_HISTORY, "リリース担当", "AtlasBot").map((r) => r.id)).toEqual(["h1", "h3"]);
    expect(historyMod.filterHistory(SAMPLE_HISTORY, "リリース担当", "BorealBot")).toEqual([]);
  });
});

describe("Queue Zero #qzHistory bot label & i18n parity", () => {
  function mountQueueZeroDom(): MiniElement {
    document.body.replaceChildren();
    const wrap = document.createElement("div") as unknown as MiniElement;
    const mk = (tag: string, id: string) => {
      const el = document.createElement(tag) as unknown as MiniElement;
      el.id = id;
      wrap.appendChild(el);
      return el;
    };
    const qz = mk("section", "queueZero");
    mk("button", "queueRetry");
    mk("span", "queueWarning");
    mk("span", "statusSymbol");
    mk("img", "emptyDrawing");
    mk("h2", "emptyTitle");
    mk("p", "qzSub");
    mk("details", "emptyCause");
    mk("p", "emptyReason");
    mk("dd", "qzDone");
    mk("dd", "qzCombo");
    mk("button", "tryInbox");
    mk("button", "emptyGuide");
    mk("button", "emptyAll");
    mk("button", "qzHistory");
    mk("button", "qzRefresh");
    mk("div", "qzBots");
    mk("section", "activeWorkPanel");
    document.body.appendChild(wrap as unknown as Node);
    return qz;
  }

  test("renderQueueZeroView updates #qzHistory label for selected bot (JA & EN) and display name override", () => {
    const qz = mountQueueZeroDom();
    const st = new stateMod.DeckState();
    st.load([], [{ id: "b1", name: "AtlasBot", paused: false, chats: 1, needsYou: 0, inProgress: 1, led: "in-progress" }], "live");
    const ctx = { loaded: true, disconnected: false, demo: false, hasInbox: false, awaitingBot: 0, working: 1, entries: [] };

    // Unfiltered: default label
    deckViewMod.renderQueueZeroView(qz as unknown as HTMLElement, st, ctx, [], "");
    const btn = document.getElementById("qzHistory")!;
    expect(btn.textContent).toBe("回答履歴");
    expect(btn.getAttribute("aria-label")).toBe("回答履歴を開く");
    expect(btn.dataset.filterBot).toBeUndefined();

    // Filtered bot (JA)
    st.setFilter("AtlasBot");
    deckViewMod.renderQueueZeroView(qz as unknown as HTMLElement, st, ctx, [], "");
    expect(btn.textContent).toBe("AtlasBot の回答履歴");
    expect(btn.getAttribute("aria-label")).toBe("AtlasBot の回答履歴を開く");
    expect(btn.dataset.filterBot).toBe("AtlasBot");

    // Display name override + EN locale
    avatarsMod.setAgentOverrides({ atlasbot: { displayName: "Release Lead" } });
    i18n.setLocale("en", { persist: false });
    deckViewMod.renderQueueZeroView(qz as unknown as HTMLElement, st, ctx, [], "");
    expect(btn.textContent).toBe("Release Lead history");
    expect(btn.getAttribute("aria-label")).toBe("Open Release Lead answer history");

    // Back to unfiltered (EN)
    st.setFilter(null);
    deckViewMod.renderQueueZeroView(qz as unknown as HTMLElement, st, ctx, [], "");
    expect(btn.textContent).toBe("Answer history");
    expect(btn.getAttribute("aria-label")).toBe("Open answer history");
  });

  test("i18n keys for bot-filtered history are present in both JA and EN", () => {
    const keys = [
      "qz.historyBot",
      "qz.historyBotAria",
      "history.botFilterAria",
      "history.filteredBy",
      "history.showAll",
      "history.showAllAria",
      "history.emptyBot",
      "history.noMatchBot",
      "history.searchBot",
    ] as const;
    for (const k of keys) {
      expect(Object.hasOwn(i18n.JA, k), `JA missing ${k}`).toBe(true);
      expect(Object.hasOwn(i18n.EN, k), `EN missing ${k}`).toBe(true);
    }
    i18n.setLocale("ja", { persist: false });
    expect(i18n.t("history.filteredBy", { bot: "AtlasBot" })).toBe("AtlasBot で絞り込み中");
    i18n.setLocale("en", { persist: false });
    expect(i18n.t("history.filteredBy", { bot: "AtlasBot" })).toBe("Filtered by AtlasBot");
  });
});

describe("Template & CSS hygiene for sheet pull and bot history", () => {
  test("index.template.html includes #historySheet .dr-grip and #historyBotFilter controls", () => {
    const html = readFileSync(join(ROOT, "src/client/index.template.html"), "utf8");
    const histSection = html.slice(html.indexOf('id="historyBackdrop"'), html.indexOf('id="lexBackdrop"'));
    expect(histSection).toContain('<div class="dr-grip" aria-hidden="true"></div>');
    expect(histSection).toContain('id="historyBotFilter"');
    expect(histSection).toContain('id="historyBotFilterClear"');
    expect(histSection).toContain('id="historyListBody"');
  });

  test("mobile.ts keeps #holdSheet and #themeEditor excluded from pull-to-dismiss", () => {
    const src = readFileSync(join(ROOT, "src/client/sheets/mobile.ts"), "utf8");
    expect(src).toContain(":not(.hold-sheet)");
    expect(src).not.toContain('bindDialog($("themeEditor")');
  });

  test("72-sheet-pull-bot-history.css includes transparent tap highlight, continuous curvature, and retro 0px corners", () => {
    const css = readFileSync(join(ROOT, "src/client/styles/72-sheet-pull-bot-history.css"), "utf8");
    expect(css).toContain("-webkit-tap-highlight-color: transparent");
    expect(css).toContain("corner-shape: var(--corner-curve, round)");
    expect(css).toContain('html:is([data-design="eight"], [data-design="terminal"])');
    expect(css).toContain("border-radius: 0");
    expect(css).toContain("prefers-reduced-motion: reduce");
  });
});
