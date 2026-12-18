import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatChannel } from "../../src/shared/agent-chat";
import type { HistoryRecord } from "../../src/shared/types";
import { installMiniDom, MiniElement, MiniEvent, type InstalledDom } from "./helpers/mini-dom";
import { ROOT } from "./helpers/client-source";

let dom: InstalledDom;
let mobile: typeof import("../../src/client/sheets/mobile");
let switcherMod: typeof import("../../src/client/session-switcher");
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
  switcherMod = await import("../../src/client/session-switcher");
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

describe("R1 audit regression guards: detached target, deferred paint, click reset, and multitouch", () => {
  type FakeTouch = { identifier: number; clientX: number; clientY: number };

  function makeTouchEvent(
    type: string,
    opts: { touches: FakeTouch[]; changedTouches?: FakeTouch[]; timeStamp?: number; cancelable?: boolean },
  ): MiniEvent {
    const ev = new MiniEvent(type, { bubbles: true }) as MiniEvent & {
      touches: FakeTouch[];
      changedTouches: FakeTouch[];
      timeStamp: number;
      cancelable: boolean;
    };
    ev.touches = opts.touches;
    ev.changedTouches = opts.changedTouches ?? opts.touches;
    ev.timeStamp = opts.timeStamp ?? 100;
    ev.cancelable = opts.cancelable ?? true;
    return ev;
  }

  function makePointerEvent(
    type: string,
    opts: {
      pointerId: number;
      pointerType?: string;
      isPrimary?: boolean;
      button?: number;
      buttons?: number;
      clientX?: number;
      clientY?: number;
      timeStamp?: number;
    },
  ): MiniEvent {
    const ev = new MiniEvent(type, { bubbles: true }) as MiniEvent & Record<string, unknown>;
    ev.pointerId = opts.pointerId;
    ev.pointerType = opts.pointerType ?? "touch";
    ev.isPrimary = opts.isPrimary ?? true;
    ev.button = opts.button ?? 0;
    ev.buttons = opts.buttons ?? 1;
    ev.clientX = opts.clientX ?? 100;
    ev.clientY = opts.clientY ?? 100;
    ev.timeStamp = opts.timeStamp ?? 100;
    return ev;
  }

  function installPullHarness() {
    const g = globalThis as Record<string, unknown>;
    const savedKeys = [
      "matchMedia",
      "addEventListener",
      "removeEventListener",
      "dispatchEvent",
      "innerHeight",
      "innerWidth",
      "HTMLElement",
      "HTMLButtonElement",
    ] as const;
    const saved = new Map<string, PropertyDescriptor | undefined>(savedKeys.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)]));
    const savedCreateFrag = Object.getOwnPropertyDescriptor(document, "createDocumentFragment");
    const winListeners = new Map<string, Array<(ev: MiniEvent) => void>>();

    Object.defineProperty(g, "innerHeight", { configurable: true, writable: true, value: 915 });
    Object.defineProperty(g, "innerWidth", { configurable: true, writable: true, value: 412 });
    Object.defineProperty(g, "HTMLElement", { configurable: true, writable: true, value: MiniElement });
    Object.defineProperty(g, "HTMLButtonElement", { configurable: true, writable: true, value: MiniElement });
    if (typeof (document as unknown as { createDocumentFragment?: unknown }).createDocumentFragment !== "function") {
      Object.defineProperty(document, "createDocumentFragment", {
        configurable: true,
        writable: true,
        value: () => {
          const frag = new MiniElement("#fragment");
          return frag;
        },
      });
    }
    // MiniElement.replaceChildren treats a fragment element as a child unless flattened; patch replaceChildren for fragments
    const origReplaceChildren = MiniElement.prototype.replaceChildren;
    MiniElement.prototype.replaceChildren = function (...ns) {
      const flat: typeof ns = [];
      for (const n of ns) {
        if (n instanceof MiniElement && n.tagName === "#FRAGMENT") {
          flat.push(...n.childNodes);
        } else {
          flat.push(n);
        }
      }
      origReplaceChildren.apply(this, flat);
    };

    Object.defineProperty(g, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query.includes("max-width: 899px"),
        media: query,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
    Object.defineProperty(g, "addEventListener", {
      configurable: true,
      writable: true,
      value: (type: string, fn: (ev: MiniEvent) => void) => {
        const list = winListeners.get(type) ?? [];
        list.push(fn);
        winListeners.set(type, list);
      },
    });
    Object.defineProperty(g, "removeEventListener", {
      configurable: true,
      writable: true,
      value: (type: string, fn: (ev: MiniEvent) => void) => {
        winListeners.set(
          type,
          (winListeners.get(type) ?? []).filter((f) => f !== fn),
        );
      },
    });
    Object.defineProperty(g, "dispatchEvent", {
      configurable: true,
      writable: true,
      value: (ev: MiniEvent) => {
        for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
        return !ev.defaultPrevented;
      },
    });

    const restore = () => {
      MiniElement.prototype.replaceChildren = origReplaceChildren;
      (document as unknown as { hidden?: boolean }).hidden = false;
      if (savedCreateFrag) Object.defineProperty(document, "createDocumentFragment", savedCreateFrag);
      else delete (document as unknown as Record<string, unknown>).createDocumentFragment;
      for (const [k, d] of saved) {
        if (d) Object.defineProperty(g, k, d);
        else delete g[k];
      }
    };

    return { winListeners, restore };
  }

  test("[P1-1] bindScrollTopPull keeps tracking touchmove/touchend after startTarget is detached by replaceChildren", () => {
    const harness = installPullHarness();
    try {
      document.body.replaceChildren();
      const backdrop = document.createElement("div") as unknown as MiniElement;
      const sheet = document.createElement("section") as unknown as MiniElement;
      sheet.clientHeight = 500;
      const scroller = document.createElement("div") as unknown as MiniElement;
      const row = document.createElement("button") as unknown as MiniElement;
      row.className = "cs-row";
      scroller.appendChild(row);
      sheet.appendChild(scroller);
      backdrop.appendChild(sheet);
      document.body.appendChild(backdrop as unknown as Node);

      let open = true;
      let dismissed = 0;
      let pullEnds = 0;
      sheet.addEventListener(mobile.SHEET_PULL_END_EVENT, () => pullEnds++);

      mobile.bindScrollTopPull({
        sheet: sheet as unknown as HTMLElement,
        scroller: scroller as unknown as HTMLElement,
        isOpen: () => open,
        onDismiss: () => {
          dismissed++;
          open = false;
        },
        excludeSelector: "a, input, textarea, select",
        resetTarget: backdrop as unknown as HTMLElement,
      });

      // Start pull on child row, drag down 70px -> pulling="1"
      row.dispatchEvent(makeTouchEvent("touchstart", { touches: [{ identifier: 1, clientX: 120, clientY: 100 }], timeStamp: 100 }));
      row.dispatchEvent(makeTouchEvent("touchmove", { touches: [{ identifier: 1, clientX: 120, clientY: 170 }], timeStamp: 160 }));
      expect(sheet.dataset.pulling).toBe("1");
      expect(sheet.style.translate).toBe("0 70px");

      // Simulate polling replaceChildren() detaching the active touch target mid-pull
      scroller.replaceChildren(document.createElement("button") as unknown as MiniElement);
      expect(row.parentNode).toBeNull();

      // Blink continues delivering touchmove & touchend directly to the detached row
      row.dispatchEvent(makeTouchEvent("touchmove", { touches: [{ identifier: 1, clientX: 120, clientY: 316 }], timeStamp: 220 }));
      expect(sheet.style.translate).toBe("0 216px");

      row.dispatchEvent(
        makeTouchEvent("touchend", { touches: [], changedTouches: [{ identifier: 1, clientX: 120, clientY: 316 }], timeStamp: 240 }),
      );
      expect(sheet.dataset.pulling).toBeUndefined();
      expect(sheet.style.translate ?? "").toBe("");
      expect(dismissed).toBe(1);
      expect(open).toBe(false);
      expect(pullEnds).toBe(0);

      // Reopen sheet: sub-threshold snap-back on detached target clears state and dispatches SHEET_PULL_END_EVENT
      open = true;
      const row2 = scroller.firstElementChild!;
      row2.dispatchEvent(makeTouchEvent("touchstart", { touches: [{ identifier: 2, clientX: 120, clientY: 100 }], timeStamp: 500 }));
      row2.dispatchEvent(makeTouchEvent("touchmove", { touches: [{ identifier: 2, clientX: 120, clientY: 140 }], timeStamp: 700 }));
      scroller.replaceChildren(document.createElement("button") as unknown as MiniElement);
      row2.dispatchEvent(
        makeTouchEvent("touchend", { touches: [], changedTouches: [{ identifier: 2, clientX: 120, clientY: 140 }], timeStamp: 950 }),
      );
      expect(sheet.dataset.pulling).toBeUndefined();
      expect(sheet.style.translate ?? "").toBe("");
      expect(dismissed).toBe(1);
      expect(pullEnds).toBe(1);

      // Window blur & visibilitychange abort active pull cleanly and detach listeners
      const row3 = scroller.firstElementChild!;
      row3.dispatchEvent(makeTouchEvent("touchstart", { touches: [{ identifier: 3, clientX: 120, clientY: 100 }], timeStamp: 1200 }));
      row3.dispatchEvent(makeTouchEvent("touchmove", { touches: [{ identifier: 3, clientX: 120, clientY: 180 }], timeStamp: 1250 }));
      expect(sheet.dataset.pulling).toBe("1");
      (window as unknown as { dispatchEvent(ev: MiniEvent): boolean }).dispatchEvent(new MiniEvent("blur"));
      expect(sheet.dataset.pulling).toBeUndefined();
      expect(sheet.style.translate ?? "").toBe("");
      expect(pullEnds).toBe(2);

      row3.dispatchEvent(makeTouchEvent("touchstart", { touches: [{ identifier: 4, clientX: 120, clientY: 100 }], timeStamp: 1400 }));
      row3.dispatchEvent(makeTouchEvent("touchmove", { touches: [{ identifier: 4, clientX: 120, clientY: 180 }], timeStamp: 1450 }));
      (document as unknown as { hidden: boolean }).hidden = true;
      (document as unknown as { dispatchEvent(ev: MiniEvent): boolean }).dispatchEvent(new MiniEvent("visibilitychange"));
      expect(sheet.dataset.pulling).toBeUndefined();
      expect(sheet.style.translate ?? "").toBe("");
      expect(pullEnds).toBe(3);
    } finally {
      harness.restore();
    }
  });

  test("[P1-1] createSessionSwitcher defers paintSheet() while pulling='1' and flushes on SHEET_PULL_END_EVENT", () => {
    const harness = installPullHarness();
    try {
      document.body.replaceChildren();
      const destBar = document.createElement("div") as unknown as MiniElement;
      const destBtn = document.createElement("button") as unknown as MiniElement;
      const nextUnreadBtn = document.createElement("button") as unknown as MiniElement;
      const sheet = document.createElement("dialog") as unknown as MiniElement & {
        open: boolean;
        showModal: () => void;
        close: () => void;
      };
      sheet.open = false;
      sheet.showModal = () => {
        sheet.open = true;
      };
      sheet.close = () => {
        sheet.open = false;
        sheet.dispatchEvent(new MiniEvent("close"));
      };
      const sheetTitle = document.createElement("h2") as unknown as MiniElement;
      const sheetSub = document.createElement("p") as unknown as MiniElement;
      const sheetClose = document.createElement("button") as unknown as MiniElement;
      const sheetList = document.createElement("div") as unknown as MiniElement;
      const deleteDialog = document.createElement("dialog") as unknown as MiniElement & {
        open: boolean;
        showModal: () => void;
        close: () => void;
      };
      deleteDialog.open = false;
      deleteDialog.showModal = () => {
        deleteDialog.open = true;
      };
      deleteDialog.close = () => {
        deleteDialog.open = false;
        deleteDialog.dispatchEvent(new MiniEvent("close"));
      };
      const deleteTitle = document.createElement("h4") as unknown as MiniElement;
      const deleteBody = document.createElement("p") as unknown as MiniElement;
      const deleteCancel = document.createElement("button") as unknown as MiniElement;
      const deleteConfirm = document.createElement("button") as unknown as MiniElement;
      deleteDialog.append(deleteTitle, deleteBody, deleteCancel, deleteConfirm);
      sheet.append(sheetTitle, sheetSub, sheetClose, sheetList);
      document.body.append(
        destBar as unknown as Node,
        destBtn as unknown as Node,
        nextUnreadBtn as unknown as Node,
        sheet as unknown as Node,
        deleteDialog as unknown as Node,
      );

      const switcher = switcherMod.createSessionSwitcher({
        els: {
          destBar: destBar as unknown as HTMLElement,
          destBtn: destBtn as unknown as HTMLButtonElement,
          nextUnreadBtn: nextUnreadBtn as unknown as HTMLButtonElement,
          sheet: sheet as unknown as HTMLDialogElement,
          sheetTitle: sheetTitle as unknown as HTMLElement,
          sheetSub: sheetSub as unknown as HTMLElement,
          sheetClose: sheetClose as unknown as HTMLButtonElement,
          sheetList: sheetList as unknown as HTMLElement,
          deleteDialog: deleteDialog as unknown as HTMLDialogElement,
          deleteTitle: deleteTitle as unknown as HTMLElement,
          deleteBody: deleteBody as unknown as HTMLElement,
          deleteCancel: deleteCancel as unknown as HTMLButtonElement,
          deleteConfirm: deleteConfirm as unknown as HTMLButtonElement,
        },
        onSelect: () => {},
      });

      const ch1: ChatChannel = { key: "k1", source: "orca", title: "Initial Thread Title", state: "open", lastActivityAt: 1_770_000_000_000 };
      const ch2: ChatChannel = { key: "k2", source: "orca", title: "Secondary Thread", state: "open", lastActivityAt: 1_770_000_010_000 };
      switcher.render({ agent: "AtlasBot", channels: [ch1, ch2], selectedKey: "k1", visible: true });
      switcher.open(false);

      const initialRow = sheetList.querySelector('.cs-row[data-channel-key="k1"]')!;
      expect(initialRow).not.toBeNull();
      expect(initialRow.textContent).toContain("Initial Thread Title");

      // Polling update arrives while sheet is actively being pulled -> DOM must NOT be replaced yet
      sheet.dataset.pulling = "1";
      switcher.render({
        agent: "AtlasBot",
        channels: [{ ...ch1, title: "Updated Title From Poll" }, ch2],
        selectedKey: "k1",
        visible: true,
      });
      expect(sheetList.querySelector('.cs-row[data-channel-key="k1"]')).toBe(initialRow);
      expect(initialRow.textContent).toContain("Initial Thread Title");

      // Once pull ends and sheet remains open, deferred repaint flushes immediately
      delete sheet.dataset.pulling;
      sheet.dispatchEvent(new MiniEvent(mobile.SHEET_PULL_END_EVENT));
      const flushedRow = sheetList.querySelector('.cs-row[data-channel-key="k1"]')!;
      expect(flushedRow).not.toBe(initialRow);
      expect(flushedRow.textContent).toContain("Updated Title From Poll");
    } finally {
      harness.restore();
    }
  });

  test("[P1-2] bindScrollTopPull resets suppressClickUntil on new touchstart and non-touch pointerdown", () => {
    const harness = installPullHarness();
    try {
      document.body.replaceChildren();
      const sheet = document.createElement("section") as unknown as MiniElement;
      sheet.clientHeight = 600;
      const scroller = document.createElement("div") as unknown as MiniElement;
      const chipBtn = document.createElement("button") as unknown as MiniElement;
      chipBtn.className = "att-chip";
      const bodyArea = document.createElement("p") as unknown as MiniElement;
      scroller.append(bodyArea, chipBtn);
      sheet.appendChild(scroller);
      document.body.appendChild(sheet as unknown as Node);

      mobile.bindScrollTopPull({
        sheet: sheet as unknown as HTMLElement,
        scroller: scroller as unknown as HTMLElement,
        isOpen: () => true,
        onDismiss: () => {},
        excludeSelector: "button, a, input",
      });

      // Sub-threshold partial swipe on bodyArea sets suppressClickUntil
      bodyArea.dispatchEvent(makeTouchEvent("touchstart", { touches: [{ identifier: 1, clientX: 100, clientY: 100 }], timeStamp: 100 }));
      bodyArea.dispatchEvent(makeTouchEvent("touchmove", { touches: [{ identifier: 1, clientX: 100, clientY: 134 }], timeStamp: 350 }));
      bodyArea.dispatchEvent(
        makeTouchEvent("touchend", { touches: [], changedTouches: [{ identifier: 1, clientX: 100, clientY: 134 }], timeStamp: 420 }),
      );

      // Synthetic click with NO new touchstart is suppressed
      const syntheticClick = new MiniEvent("click", { bubbles: true, detail: 1 });
      bodyArea.dispatchEvent(syntheticClick);
      expect(syntheticClick.defaultPrevented).toBe(true);
      expect(syntheticClick.propagationStopped).toBe(true);

      // Another partial swipe, followed immediately by a new touchstart on an excluded <button> chip
      bodyArea.dispatchEvent(makeTouchEvent("touchstart", { touches: [{ identifier: 2, clientX: 100, clientY: 100 }], timeStamp: 500 }));
      bodyArea.dispatchEvent(makeTouchEvent("touchmove", { touches: [{ identifier: 2, clientX: 100, clientY: 134 }], timeStamp: 750 }));
      bodyArea.dispatchEvent(
        makeTouchEvent("touchend", { touches: [], changedTouches: [{ identifier: 2, clientX: 100, clientY: 134 }], timeStamp: 820 }),
      );

      chipBtn.dispatchEvent(makeTouchEvent("touchstart", { touches: [{ identifier: 3, clientX: 100, clientY: 120 }], timeStamp: 900 }));
      chipBtn.dispatchEvent(
        makeTouchEvent("touchend", { touches: [], changedTouches: [{ identifier: 3, clientX: 100, clientY: 120 }], timeStamp: 910 }),
      );
      const realTapClick = new MiniEvent("click", { bubbles: true, detail: 1 });
      chipBtn.dispatchEvent(realTapClick);
      expect(realTapClick.defaultPrevented).toBe(false);
      expect(realTapClick.propagationStopped).toBe(false);

      // Non-touch pointerdown also clears suppressClickUntil immediately
      bodyArea.dispatchEvent(makeTouchEvent("touchstart", { touches: [{ identifier: 4, clientX: 100, clientY: 100 }], timeStamp: 1000 }));
      bodyArea.dispatchEvent(makeTouchEvent("touchmove", { touches: [{ identifier: 4, clientX: 100, clientY: 134 }], timeStamp: 1250 }));
      bodyArea.dispatchEvent(
        makeTouchEvent("touchend", { touches: [], changedTouches: [{ identifier: 4, clientX: 100, clientY: 134 }], timeStamp: 1320 }),
      );
      chipBtn.dispatchEvent(makePointerEvent("pointerdown", { pointerId: 10, pointerType: "mouse", timeStamp: 1380 }));
      const mouseClick = new MiniEvent("click", { bubbles: true, detail: 1 });
      chipBtn.dispatchEvent(mouseClick);
      expect(mouseClick.defaultPrevented).toBe(false);
      expect(mouseClick.propagationStopped).toBe(false);
    } finally {
      harness.restore();
    }
  });

  test("[P2-1] bindScrollTopPull and bindHandlePull cancel cleanly on second-finger static tap without false dismiss", () => {
    const harness = installPullHarness();
    try {
      document.body.replaceChildren();
      const sheet = document.createElement("section") as unknown as MiniElement;
      sheet.clientHeight = 500;
      const handle = document.createElement("div") as unknown as MiniElement;
      const scroller = document.createElement("div") as unknown as MiniElement;
      const row = document.createElement("button") as unknown as MiniElement;
      scroller.appendChild(row);
      sheet.append(handle, scroller);
      document.body.appendChild(sheet as unknown as Node);

      let dismissed = 0;
      mobile.bindHandlePull({
        sheet: sheet as unknown as HTMLElement,
        handles: [handle as unknown as HTMLElement],
        isOpen: () => true,
        onDismiss: () => dismissed++,
      });
      mobile.bindScrollTopPull({
        sheet: sheet as unknown as HTMLElement,
        scroller: scroller as unknown as HTMLElement,
        isOpen: () => true,
        onDismiss: () => dismissed++,
        excludeSelector: "a, input",
      });

      // Scroll-top pull: finger 1 holds at dy=170px, finger 2 static-taps (touchstart -> touchend, NO touchmove)
      row.dispatchEvent(makeTouchEvent("touchstart", { touches: [{ identifier: 1, clientX: 100, clientY: 100 }], timeStamp: 100 }));
      row.dispatchEvent(makeTouchEvent("touchmove", { touches: [{ identifier: 1, clientX: 100, clientY: 270 }], timeStamp: 180 }));
      expect(sheet.dataset.pulling).toBe("1");
      expect(sheet.style.translate).toBe("0 170px");

      row.dispatchEvent(
        makeTouchEvent("touchstart", {
          touches: [
            { identifier: 1, clientX: 100, clientY: 270 },
            { identifier: 2, clientX: 220, clientY: 270 },
          ],
          changedTouches: [{ identifier: 2, clientX: 220, clientY: 270 }],
          timeStamp: 200,
        }),
      );
      expect(sheet.dataset.pulling).toBeUndefined();
      expect(sheet.style.translate ?? "").toBe("");

      row.dispatchEvent(
        makeTouchEvent("touchend", {
          touches: [{ identifier: 1, clientX: 100, clientY: 270 }],
          changedTouches: [{ identifier: 2, clientX: 220, clientY: 270 }],
          timeStamp: 230,
        }),
      );
      row.dispatchEvent(
        makeTouchEvent("touchend", {
          touches: [],
          changedTouches: [{ identifier: 1, clientX: 100, clientY: 270 }],
          timeStamp: 280,
        }),
      );
      expect(dismissed).toBe(0);

      // Even if 2nd finger touchstart was missed, touchend with mismatched touchId must not dismiss
      row.dispatchEvent(makeTouchEvent("touchstart", { touches: [{ identifier: 5, clientX: 100, clientY: 100 }], timeStamp: 400 }));
      row.dispatchEvent(makeTouchEvent("touchmove", { touches: [{ identifier: 5, clientX: 100, clientY: 270 }], timeStamp: 480 }));
      row.dispatchEvent(
        makeTouchEvent("touchend", {
          touches: [{ identifier: 5, clientX: 100, clientY: 270 }],
          changedTouches: [{ identifier: 6, clientX: 220, clientY: 270 }],
          timeStamp: 500,
        }),
      );
      expect(sheet.dataset.pulling).toBeUndefined();
      expect(dismissed).toBe(0);

      // Handle pull: finger 1 holds at dy=170px, finger 2 pointerdown cancels cleanly
      handle.dispatchEvent(makePointerEvent("pointerdown", { pointerId: 11, isPrimary: true, clientY: 50, timeStamp: 600 }));
      handle.dispatchEvent(makePointerEvent("pointermove", { pointerId: 11, isPrimary: true, clientY: 220, timeStamp: 660 }));
      expect(sheet.dataset.pulling).toBe("1");
      expect(sheet.style.translate).toBe("0 170px");

      handle.dispatchEvent(makePointerEvent("pointerdown", { pointerId: 12, isPrimary: false, clientY: 80, timeStamp: 680 }));
      expect(sheet.dataset.pulling).toBeUndefined();
      expect(sheet.style.translate ?? "").toBe("");

      handle.dispatchEvent(makePointerEvent("pointerup", { pointerId: 11, isPrimary: true, clientY: 220, timeStamp: 720 }));
      expect(dismissed).toBe(0);

      // Subsequent normal single-finger pull still dismisses cleanly
      handle.dispatchEvent(makePointerEvent("pointerdown", { pointerId: 13, isPrimary: true, clientY: 50, timeStamp: 900 }));
      handle.dispatchEvent(makePointerEvent("pointermove", { pointerId: 13, isPrimary: true, clientY: 250, timeStamp: 960 }));
      handle.dispatchEvent(makePointerEvent("pointerup", { pointerId: 13, isPrimary: true, clientY: 250, timeStamp: 990 }));
      expect(dismissed).toBe(1);
    } finally {
      harness.restore();
    }
  });
});
