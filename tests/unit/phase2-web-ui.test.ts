// Phase 2 unit tests: 30-minute Snooze store, Bot filter logic, Custom quick-reply chip store,
// Before/After comparison slider clamping & gesture arbitration, QR SVG DOMParser sanitizer,
// and Settings P2 polish guards.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { BotStatus, Card } from "../../src/shared/types";
import { renderQrSvg } from "../../src/shared/qr";
import {
  adoptLegacyChips,
  BUILT_IN_QUICK_REPLIES,
  cleanQuickReplyLabel,
  defaultQuickReplies,
  QUICK_REPLY_CUSTOM_MAX,
  QUICK_REPLY_LABEL_MAX,
  validateQuickReplies,
} from "../../src/shared/quick-replies";
import {
  beginCompareDrag,
  clampComparePct,
  endCompareDrag,
  isCompareDragging,
  percentFromClientX,
  resetCompareDrag,
  resolveComparePair,
} from "../../src/client/compare-slider";
import { GestureTracker } from "../../src/client/gestures";
import { sanitizeQrSvg } from "../../src/client/qr-sanitize";
import { SNOOZE_DURATION_MS, SNOOZE_STORAGE_KEY, SnoozeStore } from "../../src/client/snooze";
import { DeckState } from "../../src/client/state";
import { installMiniDom, type InstalledDom } from "./helpers/mini-dom";

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

const card = (id: string, botName = "AlphaBot"): Card => ({ id, botName, title: id, itemNumber: 1 }) as unknown as Card;
const bot = (name: string): BotStatus =>
  ({ id: name, name, paused: false, chats: 1, needsYou: 1, inProgress: 0, led: "needs-you" }) as unknown as BotStatus;

describe("SnoozeStore (30-minute local snooze)", () => {
  test("snoozes for 30 minutes, auto-restores on expiry, and supports manual restoreAll", () => {
    const storage = makeMemoryStorage();
    const t0 = 1_700_000_000_000;
    const store = new SnoozeStore(storage, t0);

    const until = store.snooze("inbox:1", t0);
    expect(until).toBe(t0 + SNOOZE_DURATION_MS);
    expect(SNOOZE_DURATION_MS).toBe(30 * 60_000);
    expect(store.isSnoozed("inbox:1", t0 + 1000)).toBe(true);
    expect(store.nextExpiry(t0 + 1000)).toBe(until);
    expect(JSON.parse(storage.getItem(SNOOZE_STORAGE_KEY)!)).toEqual({ "inbox:1": until });

    // Second card with shorter custom duration expires first
    const until2 = store.snooze("inbox:2", t0 + 1000, 60_000);
    expect(store.nextExpiry(t0 + 1000)).toBe(until2);

    // At expiry of inbox:2, only inbox:2 auto-restores
    const expired = store.pruneExpired(until2);
    expect(expired).toEqual(["inbox:2"]);
    expect(store.isSnoozed("inbox:2", until2)).toBe(false);
    expect(store.isSnoozed("inbox:1", until2)).toBe(true);

    // Manual restoreAll clears remaining entries and removes key from storage
    const restored = store.restoreAll();
    expect(restored).toEqual(["inbox:1"]);
    expect(store.activeIds(until2).size).toBe(0);
    expect(store.nextExpiry(until2)).toBeNull();
    expect(storage.getItem(SNOOZE_STORAGE_KEY)).toBeNull();
  });

  test("reload drops expired entries and survives corrupted JSON", () => {
    const storage = makeMemoryStorage();
    const now = 2_000_000;
    storage.setItem(SNOOZE_STORAGE_KEY, JSON.stringify({ old: now - 1, fresh: now + 5000, bad: "nope" }));
    const store = new SnoozeStore(storage, now);
    expect([...store.activeIds(now)]).toEqual(["fresh"]);
    expect(JSON.parse(storage.getItem(SNOOZE_STORAGE_KEY)!)).toEqual({ fresh: now + 5000 });

    storage.setItem(SNOOZE_STORAGE_KEY, "{broken json");
    expect(store.reload(now)).toEqual({});
  });
});

describe("DeckState Bot filter chips & local snooze integration", () => {
  test("shouldShowBotFilterChips requires >= 2 unsnoozed cards across >= 2 distinct bots", () => {
    const s = new DeckState();
    s.load([card("c1", "BotA")], [bot("BotA")], "live");
    expect(s.shouldShowBotFilterChips()).toBe(false);

    s.load([card("c1", "BotA"), card("c2", "BotA")], [bot("BotA")], "live");
    expect(s.shouldShowBotFilterChips()).toBe(false);

    s.load([card("c1", "BotA"), card("c2", "BotB"), card("c3", "BotA")], [bot("BotA"), bot("BotB")], "live");
    expect(s.shouldShowBotFilterChips()).toBe(true);
    expect(s.botFilterEntries()).toEqual([
      { bot: "BotA", count: 2 },
      { bot: "BotB", count: 1 },
    ]);

    // Selecting a bot filters visible() client-side while keeping filter bar visible
    s.setFilter("BotB");
    expect(s.visible().map((c) => c.id)).toEqual(["c2"]);
    expect(s.shouldShowBotFilterChips()).toBe(true);

    // Snoozing BotB's only card hides it locally without mutating state.cards
    s.setSnoozedIds(new Set(["c2"]));
    expect(s.cards.length).toBe(3);
    expect(s.snoozedCount()).toBe(1);
    expect(s.visible()).toEqual([]);
    expect(s.countsByBot()).toEqual({ BotA: 2 });
    expect(s.shouldShowBotFilterChips()).toBe(false);

    // Restoring snoozed cards makes BotB visible again immediately
    s.setSnoozedIds(new Set());
    expect(s.snoozedCount()).toBe(0);
    expect(s.visible().map((c) => c.id)).toEqual(["c2"]);
    expect(s.shouldShowBotFilterChips()).toBe(true);
  });

  test("unified botRailEntries stays visible for one sender and keeps stable order across snooze", () => {
    const s = new DeckState();
    expect(s.shouldShowBotRail()).toBe(false);
    s.load([card("c1", "DesignBot")], [bot("DesignBot")], "live");
    expect(s.shouldShowBotRail()).toBe(true);
    expect(s.botRailEntries().map(e => [e.bot.name, e.count])).toEqual([["DesignBot", 1]]);

    s.load(
      [card("c1", "DesignBot"), card("c2", "BuildBot"), card("c3", "DesignBot")],
      [bot("DesignBot"), bot("BuildBot")],
      "live",
    );
    expect(s.shouldShowBotRail()).toBe(true);
    expect(s.botRailEntries().map((e) => [e.bot.name, e.count])).toEqual([
      ["DesignBot", 2],
      ["BuildBot", 1],
    ]);

    // Snoozing DesignBot's first card leaves [BuildBot, DesignBot] in deck, but unified rail keeps DesignBot -> BuildBot order
    s.setSnoozedIds(new Set(["c1"]));
    expect(s.botRailEntries().map((e) => [e.bot.name, e.count])).toEqual([
      ["DesignBot", 1],
      ["BuildBot", 1],
    ]);
    expect(s.botFilterEntries()).toEqual([
      { bot: "DesignBot", count: 1 },
      { bot: "BuildBot", count: 1 },
    ]);

    // Selecting a bot with 0 pending cards preserves it in botRailEntries with count 0 (matches 残 0 / Queue Zero)
    s.setSnoozedIds(new Set());
    s.load([card("c1", "DesignBot")], [bot("DesignBot"), bot("BuildBot")], "live");
    s.setFilter("BuildBot");
    expect(s.remaining()).toBe(0);
    expect(s.shouldShowBotRail()).toBe(true);
    expect(s.botRailEntries().map((e) => [e.bot.name, e.count])).toEqual([
      ["DesignBot", 1],
      ["BuildBot", 0],
    ]);
  });
});

describe("Custom quick-reply chip store", () => {
  test("trims, caps the label, deduplicates, caps the number of items, removes cleanly, and survives broken data", () => {
    let n = 0;
    const newId = () => `own-${++n}`;
    const add = (q: ReturnType<typeof defaultQuickReplies>, phrase: string) => adoptLegacyChips(q, [phrase], newId);
    const save = (custom: unknown[]) => validateQuickReplies({ version: 1, hiddenBuiltIns: [], custom });
    expect(cleanQuickReplyLabel("  hello \n  world  ")).toBe("hello world");
    expect(save([{ id: "a", label: "a".repeat(QUICK_REPLY_LABEL_MAX + 1), prompt: "p" }]).ok).toBe(false);
    expect(save([{ id: "a", label: "", prompt: "   " }]).ok).toBe(false);

    // Reject empty and built-in duplicates
    let q = defaultQuickReplies();
    expect(add(q, "   ").added).toBe(0);
    expect(add(q, BUILT_IN_QUICK_REPLIES[0]!.ja.prompt).added).toBe(0);

    // Add valid phrase and reject case-insensitive duplicate
    const r1 = add(q, "  LGTM — ship it  ");
    expect(r1.added).toBe(1);
    q = r1.next;
    expect(q.custom[0]!.prompt).toBe("LGTM — ship it");
    expect(add(q, "lgtm — ship it").added).toBe(0);

    // Fill to the limit and verify the next one is not taken
    for (let i = 2; i <= QUICK_REPLY_CUSTOM_MAX; i++) {
      const r = add(q, `Phrase #${i}`);
      expect(r.added).toBe(1);
      q = r.next;
    }
    expect(q.custom.length).toBe(QUICK_REPLY_CUSTOM_MAX);
    const over = add(q, "One too many");
    expect(over.added).toBe(0);
    expect(over.left).toEqual(["One too many"]);

    // Remove works and frees a slot
    const afterRemove = save(q.custom.filter((c) => c.prompt !== "LGTM — ship it"));
    if (!afterRemove.ok) throw new Error(afterRemove.error);
    expect(afterRemove.value.custom.length).toBe(QUICK_REPLY_CUSTOM_MAX - 1);
    expect(afterRemove.value.custom.some((c) => c.prompt === "LGTM — ship it")).toBe(false);
    expect(add(afterRemove.value, "Fresh phrase").added).toBe(1);

    // Corrupted data is refused, so the caller falls back to the defaults
    for (const broken of ["not-json", null, [], { version: 1 }]) expect(validateQuickReplies(broken).ok).toBe(false);
  });
});

describe("Comparison slider math & active-drag guard", () => {
  afterEach(() => resetCompareDrag());

  test("clampComparePct & percentFromClientX clamp strictly to [0, 100]", () => {
    expect(clampComparePct(-20)).toBe(0);
    expect(clampComparePct(145)).toBe(100);
    expect(clampComparePct(Number.NaN)).toBe(50);
    expect(clampComparePct(Number.POSITIVE_INFINITY)).toBe(50);
    expect(clampComparePct(37.46)).toBe(37.5);

    expect(percentFromClientX(100, 100, 200)).toBe(0);
    expect(percentFromClientX(200, 100, 200)).toBe(50);
    expect(percentFromClientX(300, 100, 200)).toBe(100);
    expect(percentFromClientX(50, 100, 200)).toBe(0);
    expect(percentFromClientX(450, 100, 200)).toBe(100);
    expect(percentFromClientX(150, 100, 0)).toBe(50);
  });

  test("resolveComparePair guarantees two distinct indices within bounds", () => {
    expect(resolveComparePair(2)).toEqual([0, 1]);
    expect(resolveComparePair(3, 1, 1)).toEqual([1, 2]);
    expect(resolveComparePair(4, 2, 0)).toEqual([2, 0]);
    expect(resolveComparePair(3, 99, -1)).toEqual([0, 1]);
  });

  test("active compare-drag guard blocks GestureTracker from starting or committing card swipes", () => {
    const tracker = new GestureTracker({
      edges: () => ({ right: true, left: true, up: false, down: false }),
      zoomable: false,
      isBlocked: isCompareDragging,
    });

    beginCompareDrag(7);
    expect(isCompareDragging()).toBe(true);
    expect(tracker.down(7, 200, 200, 0)).toEqual({ kind: "none" });
    expect(tracker.move(7, 360, 200, 40)).toEqual({ kind: "none" });
    expect(tracker.up(7, 360, 200, 60)).toEqual({ kind: "none" });

    endCompareDrag(7);
    expect(isCompareDragging()).toBe(false);

    // Normal horizontal card swipe commits again once compare drag ends
    expect(tracker.down(8, 100, 200, 100).kind).toBe("press");
    expect(tracker.move(8, 220, 200, 150).kind).toBe("drag");
    const committed = tracker.up(8, 220, 200, 170);
    expect(committed.kind).toBe("commit");
    if (committed.kind === "commit") expect(committed.dir).toBe("right");
  });
});

// Minimal XML/SVG parser shim for unit-testing sanitizeQrSvg under Bun (no browser DOMParser in Bun).
interface FakeXmlNode {
  tagName: string;
  localName: string;
  attributes: Array<{ name: string; value: string }>;
  children: FakeXmlNode[];
  textContent: string;
}

function makeFakeSvgParser() {
  return {
    parseFromString(markup: string, mime: string): Document {
      expect(mime).toBe("image/svg+xml");
      const stack: FakeXmlNode[] = [];
      let root: FakeXmlNode | null = null;
      const allTags: FakeXmlNode[] = [];
      const tokenRe = /<(\/?)([a-zA-Z][\w:-]*)([^>]*?)(\/?)>|([^<]+)/g;
      let m: RegExpExecArray | null;
      while ((m = tokenRe.exec(markup)) !== null) {
        if (m[5] !== undefined) {
          const top = stack[stack.length - 1];
          if (top) top.textContent += m[5];
          continue;
        }
        const closing = m[1] === "/";
        const name = m[2]!;
        const attrRaw = m[3] ?? "";
        const selfClosing = m[4] === "/";
        if (closing) {
          stack.pop();
          continue;
        }
        const attrs: Array<{ name: string; value: string }> = [];
        const attrRe = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
        let am: RegExpExecArray | null;
        while ((am = attrRe.exec(attrRaw)) !== null) {
          attrs.push({ name: am[1]!, value: am[2] ?? am[3] ?? "" });
        }
        const node: FakeXmlNode = {
          tagName: name,
          localName: name.includes(":") ? name.split(":").pop()! : name,
          attributes: attrs,
          children: [],
          textContent: "",
        };
        allTags.push(node);
        if (stack.length === 0) root = node;
        else stack[stack.length - 1]!.children.push(node);
        if (!selfClosing) stack.push(node);
      }
      return {
        documentElement: root as unknown as HTMLElement,
        getElementsByTagName: (tag: string) =>
          allTags.filter((n) => n.localName.toLowerCase() === tag.toLowerCase()) as unknown as HTMLCollectionOf<Element>,
      } as unknown as Document;
    },
  };
}

describe("QR SVG sanitizer & Settings P2 polish", () => {
  let dom: InstalledDom;

  beforeAll(() => {
    dom = installMiniDom({ language: "ja-JP" });
  });
  afterAll(() => dom.restore());

  test("sanitizeQrSvg accepts real renderQrSvg output and rebuilds safe SVG DOM", () => {
    const svgText = renderQrSvg("http://127.0.0.1:4177");
    const safe = sanitizeQrSvg(svgText, { parser: makeFakeSvgParser(), doc: document });
    expect(safe).not.toBeNull();
    expect(safe!.tagName.toLowerCase()).toBe("svg");
    expect(safe!.getAttribute("viewBox")).toBeTruthy();
    expect(safe!.children.length).toBeGreaterThanOrEqual(2);
    expect(safe!.querySelector("script")).toBeNull();
    expect(safe!.querySelector("foreignObject")).toBeNull();
  });

  test("sanitizeQrSvg rejects <script>, <foreignObject>, on* attributes, javascript: URIs, and non-svg roots", () => {
    const parser = makeFakeSvgParser();
    const malicious = [
      "<html><body>not svg</body></html>",
      "<svg><parsererror>bad</parsererror></svg>",
      '<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>',
      '<svg viewBox="0 0 10 10"><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject></svg>',
      '<svg viewBox="0 0 10 10" onload="alert(1)"><rect width="10" height="10"/></svg>',
      '<svg viewBox="0 0 10 10"><rect width="10" height="10" onclick="alert(1)"/></svg>',
      '<svg viewBox="0 0 10 10"><a href="javascript:alert(1)"><rect width="10" height="10"/></a></svg>',
      '<svg viewBox="0 0 10 10"><rect width="10" height="10" fill="url(javascript:alert(1))"/></svg>',
      '<svg viewBox="0 0 10 10"><rect width="10" height="10" fill="data:text/html,boom"/></svg>',
      "",
    ];
    for (const sample of malicious) {
      expect(sanitizeQrSvg(sample, { parser, doc: document }), `should reject: ${sample}`).toBeNull();
    }
  });

  test("currentOrigin guards opaque 'null' origin and copyText cleans up fallback textarea in finally", async () => {
    const settings = await import("../../src/client/sheets/settings");
    expect(settings.currentOrigin("null")).toBe("http://127.0.0.1:4177");
    expect(settings.currentOrigin("")).toBe("http://127.0.0.1:4177");
    expect(settings.currentOrigin("https://demo.example.com")).toBe("https://demo.example.com");

    // Force clipboard failure and execCommand throw to confirm textarea cleanup in finally
    const prevExec = (document as unknown as { execCommand?: unknown }).execCommand;
    (document as unknown as { execCommand: () => boolean }).execCommand = () => {
      throw new Error("copy blocked");
    };
    const beforeCount = document.body.children.length;
    try {
      const ok = await settings.copyText("hello");
      expect(ok).toBe(false);
      expect(document.body.children.length).toBe(beforeCount);
    } finally {
      if (prevExec === undefined) delete (document as unknown as { execCommand?: unknown }).execCommand;
      else (document as unknown as { execCommand?: unknown }).execCommand = prevExec;
    }
  });
});
