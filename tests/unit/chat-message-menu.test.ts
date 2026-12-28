// #414 long-press menu: pure placement and movement rules.
import { describe, expect, test } from "bun:test";
import { classifyLongPressMove, feedRevealDelta, LIFT_MAX_SHARE, lineAlignedBottom, LONG_PRESS_MS, LONG_PRESS_SLOP_PX, placeMenu, stackAround } from "../../src/client/chat-message-menu";

const bounds = { left: 0, top: 100, right: 390, bottom: 700 };
const menu = { width: 212, height: 190 };
const inside = (p: { left: number; top: number }) =>
  p.left >= bounds.left + 8 && p.left + menu.width <= bounds.right - 8 && p.top >= bounds.top + 8 && p.top + menu.height <= bounds.bottom - 8;

describe("placeMenu (vertical card)", () => {
  test("just below the bubble's row when it fits, aligned to the agent bubble's left edge", () => {
    const p = placeMenu({ bubble: { left: 18, top: 200, right: 300, bottom: 260 }, bounds, menu, align: "start", belowFrom: 278 });
    expect(p.side).toBe("below");
    expect(p.top).toBe(278 + 8);
    expect(p.left).toBe(18);
    expect(inside(p)).toBe(true);
  });
  test("above when the screen has no room below", () => {
    const p = placeMenu({ bubble: { left: 18, top: 480, right: 300, bottom: 540 }, bounds, menu, align: "start", belowFrom: 556 });
    expect(p.side).toBe("above");
    expect(p.top).toBe(480 - 8 - 190);
    expect(inside(p)).toBe(true);
  });
  test("below the bubble itself (over its time line) only when neither the row nor the top has room", () => {
    const p = placeMenu({ bubble: { left: 18, top: 150, right: 300, bottom: 480 }, bounds, menu, align: "start", belowFrom: 500 });
    expect(p.side).toBe("below");
    expect(p.top).toBe(488);
    expect(inside(p)).toBe(true);
  });
  test("over a bubble taller than the screen, under the finger, still inside", () => {
    const p = placeMenu({ bubble: { left: 18, top: 50, right: 372, bottom: 900 }, bounds, menu, align: "start", pointer: { x: 200, y: 300 } });
    expect(p.side).toBe("over");
    expect(p.top).toBe(316);
    expect(inside(p)).toBe(true);
    const low = placeMenu({ bubble: { left: 18, top: 50, right: 372, bottom: 900 }, bounds, menu, align: "start", pointer: { x: 200, y: 650 } });
    expect(low.top).toBeLessThan(650);
    expect(inside(low)).toBe(true);
  });
  test("owner bubbles align to the right edge and clamp at both screen edges", () => {
    const p = placeMenu({ bubble: { left: 200, top: 200, right: 372, bottom: 250 }, bounds, menu, align: "end" });
    expect(p.left + menu.width).toBe(372);
    const narrow = placeMenu({ bubble: { left: 340, top: 200, right: 389, bottom: 250 }, bounds, menu, align: "start" });
    expect(narrow.left).toBe(390 - 8 - 212);
    const leftEdge = placeMenu({ bubble: { left: -40, top: 200, right: 50, bottom: 250 }, bounds, menu, align: "end" });
    expect(leftEdge.left).toBe(8);
  });
  test("a long bubble is brought forward at most ~40-45% of the sheet, leaving room for the card", () => {
    expect(LIFT_MAX_SHARE).toBeGreaterThanOrEqual(0.4);
    expect(LIFT_MAX_SHARE).toBeLessThanOrEqual(0.45);
    const cap = Math.round((bounds.bottom - bounds.top) * LIFT_MAX_SHARE);
    const hole = { left: 18, top: 108, right: 372, bottom: 108 + cap };
    const p = placeMenu({ bubble: hole, bounds, menu, align: "start", gap: 6, belowFrom: hole.bottom });
    expect(p.side).toBe("below");
    expect(p.top).toBe(hole.bottom + 6);
    expect(inside(p)).toBe(true);
  });
  test("the card's edge lines up with a sub-pixel bubble edge (a 1px lift rim outside it included)", () => {
    const rim = 1;
    const agent = placeMenu({ bubble: { left: 19.4 - rim, top: 200, right: 300.6 + rim, bottom: 260 }, bounds, menu, align: "start" });
    expect(agent.left).toBeCloseTo(18.4, 5);
    const owner = placeMenu({ bubble: { left: 160.3 - rim, top: 200, right: 371.3 + rim, bottom: 250 }, bounds, menu, align: "end" });
    expect(owner.left + menu.width).toBeCloseTo(372.3, 5);
  });
  test("a menu wider than the bounds starts at the margin", () => {
    const p = placeMenu({ bubble: { left: 18, top: 200, right: 300, bottom: 260 }, bounds: { ...bounds, right: 200 }, menu, align: "end" });
    expect(p.left).toBe(8);
  });
});

describe("stackAround (reaction bar, bubble and card never share a pixel)", () => {
  const at = (top: number, bottom: number, extra: { card?: number; belowFrom?: number; lo?: number; hi?: number } = {}) =>
    stackAround({ bubble: { top, bottom }, lo: 8, hi: 560, card: 173, pill: 56, gap: 6, ...extra });
  test("bar above and card below, under the bubble's own attachments when they fit", () => {
    expect(at(200, 260)).toEqual({ side: "below", cardTop: 266, pillTop: 138 });
    expect(at(200, 260, { belowFrom: 300 })).toEqual({ side: "below", cardTop: 306, pillTop: 138 });
    expect(at(200, 370, { belowFrom: 400 })).toEqual({ side: "below", cardTop: 376, pillTop: 138 });
  });
  test("a bubble at the top edge has both below, one near the composer the card above", () => {
    expect(at(20, 80)).toEqual({ side: "below", cardTop: 148, pillTop: 86 });
    expect(at(400, 460)).toEqual({ side: "above", cardTop: 221, pillTop: 466 });
  });
  test("a bubble at the bottom edge has both above", () => {
    expect(at(480, 540)).toEqual({ side: "above", cardTop: 239, pillTop: 418 });
  });
  test("no room: null, and every answer keeps the gaps inside the sheet", () => {
    expect(at(150, 420)).toBeNull();
    for (const card of [143, 173]) for (let height = 40; height <= 240; height += 20) for (let top = 8; top <= 540; top += 4) {
      const s = at(top, top + height, { card });
      if (!s) continue;
      const parts = [[top, top + height], [s.pillTop, s.pillTop + 56], [s.cardTop, s.cardTop + card]].sort((a, b) => a[0]! - b[0]!);
      expect(parts[1]![0]! - parts[0]![1]!).toBeGreaterThanOrEqual(6);
      expect(parts[2]![0]! - parts[1]![1]!).toBeGreaterThanOrEqual(6);
      expect(Math.min(s.pillTop, s.cardTop)).toBeGreaterThanOrEqual(8);
      expect(Math.max(s.pillTop + 56, s.cardTop + card)).toBeLessThanOrEqual(560);
    }
  });
});

describe("classifyLongPressMove", () => {
  test("10px is the slop, matching the header pull", () => {
    expect(LONG_PRESS_MS).toBe(400);
    expect(LONG_PRESS_SLOP_PX).toBe(10);
    expect(classifyLongPressMove({ x: 0, y: 0 }, { x: 6, y: 8 })).toBe("hold");
    expect(classifyLongPressMove({ x: 0, y: 0 }, { x: 6, y: 8.1 })).toBe("cancel");
    expect(classifyLongPressMove({ x: 0, y: 0 }, { x: 0, y: 40 })).toBe("cancel");
  });
});

describe("feedRevealDelta (eval P2-3: the feed scrolls itself, never scrollIntoView)", () => {
  const view = { top: 100, bottom: 700 };
  test("a bubble above the feed is brought to the top edge", () => {
    expect(feedRevealDelta(view, { top: -300, bottom: -240 })).toBe(-300 - 108);
  });
  test("a bubble below the feed is brought to the bottom edge", () => {
    expect(feedRevealDelta(view, { top: 900, bottom: 960 })).toBe(960 - 692);
  });
  test("a bubble taller than the feed shows its top first", () => {
    expect(feedRevealDelta(view, { top: 900, bottom: 2000 })).toBe(900 - 108);
  });
  test("a bubble already in view does not move the feed", () => {
    expect(feedRevealDelta(view, { top: 300, bottom: 360 })).toBe(0);
    expect(feedRevealDelta(view, { top: 50, bottom: 150 })).toBe(0);
  });
});

describe("lineAlignedBottom (a preview taller than its room is cut between two lines)", () => {
  // 22px lines whose glyph boxes are 16px tall (3px half-leading above and below).
  const lines = Array.from({ length: 8 }, (_, i) => ({ top: 3 + i * 22, bottom: 19 + i * 22 }));
  test("the cut sits in the gap after the last whole line, never across a line", () => {
    const cut = lineAlignedBottom(lines, 100)!;
    expect(cut).toBe(88);
    expect(lines.every((l) => l.bottom <= cut || l.top >= cut)).toBe(true);
    // The space under the last line shown equals the space over the first line (3px half-leading).
    expect(cut - 85).toBe(lines[0]!.top);
  });
  test("a limit inside a gap keeps the line above it whole", () => {
    expect(lineAlignedBottom(lines, 64)).toBe(64);
    expect(lineAlignedBottom(lines, 63)).toBe(63);
    expect(lineAlignedBottom(lines, 62)).toBe(44);
  });
  test("fragments of one line count once; the last line ends at its own bottom", () => {
    const split = [...lines, { top: 4, bottom: 18 }];
    expect(lineAlignedBottom(split, 1000)).toBe(173);
  });
  test("not even one line fits: the caller keeps its own limit", () => {
    expect(lineAlignedBottom(lines, 10)).toBeNull();
    expect(lineAlignedBottom([], 30)).toBeNull();
  });
  test("with a lead, the cut keeps the first line's space under the last one, before a block gap", () => {
    // Two lines of one paragraph, then a Markdown block 19px further down (margin and padding).
    const blocks = [{ top: 3, bottom: 19 }, { top: 25, bottom: 41 }, { top: 60, bottom: 76 }];
    expect(lineAlignedBottom(blocks, 50, 3)).toBe(44);
    // Without a lead the cut runs to the middle of the gap (here the limit comes first).
    expect(lineAlignedBottom(blocks, 50)).toBe(50);
    // The lead never reaches into the next line, and the limit still bounds it.
    expect(lineAlignedBottom([{ top: 3, bottom: 19 }, { top: 20, bottom: 36 }], 30, 3)).toBe(20);
    expect(lineAlignedBottom(blocks, 42, 3)).toBe(42);
    expect(lineAlignedBottom(blocks, 1000, 3)).toBe(79);
  });
});
