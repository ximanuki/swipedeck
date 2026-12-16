// #414 long-press menu: pure placement and movement rules.
import { describe, expect, test } from "bun:test";
import { classifyLongPressMove, feedRevealDelta, LONG_PRESS_MS, LONG_PRESS_SLOP_PX, placeMenu } from "../../src/client/chat-message-menu";

const bounds = { left: 0, top: 100, right: 390, bottom: 700 };
const menu = { width: 260, height: 54 };
const inside = (p: { left: number; top: number }) =>
  p.left >= bounds.left + 8 && p.left + menu.width <= bounds.right - 8 && p.top >= bounds.top + 8 && p.top + menu.height <= bounds.bottom - 8;

describe("placeMenu", () => {
  test("above when there is room, aligned to the agent bubble's left edge", () => {
    const p = placeMenu({ bubble: { left: 18, top: 400, right: 300, bottom: 460 }, bounds, menu, align: "start" });
    expect(p.side).toBe("above");
    expect(p.top).toBe(400 - 8 - 54);
    expect(p.left).toBe(18);
    expect(inside(p)).toBe(true);
  });
  test("below when the bubble touches the top", () => {
    const p = placeMenu({ bubble: { left: 18, top: 110, right: 300, bottom: 170 }, bounds, menu, align: "start" });
    expect(p.side).toBe("below");
    expect(p.top).toBe(178);
    expect(inside(p)).toBe(true);
  });
  test("over a bubble taller than the feed, near the finger, still inside", () => {
    const p = placeMenu({ bubble: { left: 18, top: 50, right: 372, bottom: 900 }, bounds, menu, align: "start", pointer: { x: 200, y: 400 } });
    expect(p.side).toBe("over");
    expect(p.top).toBeLessThan(400);
    expect(inside(p)).toBe(true);
    const top = placeMenu({ bubble: { left: 18, top: 50, right: 372, bottom: 900 }, bounds, menu, align: "start", pointer: { x: 200, y: 105 } });
    expect(inside(top)).toBe(true);
  });
  test("owner bubbles align to the right edge and clamp at both screen edges", () => {
    const p = placeMenu({ bubble: { left: 200, top: 400, right: 372, bottom: 450 }, bounds, menu, align: "end" });
    expect(p.left + menu.width).toBe(372);
    const narrow = placeMenu({ bubble: { left: 340, top: 400, right: 389, bottom: 450 }, bounds, menu, align: "start" });
    expect(narrow.left).toBe(390 - 8 - 260);
    const leftEdge = placeMenu({ bubble: { left: -40, top: 400, right: 50, bottom: 450 }, bounds, menu, align: "end" });
    expect(leftEdge.left).toBe(8);
  });
  test("arrow points into the bubble and stays on the menu", () => {
    const p = placeMenu({ bubble: { left: 200, top: 400, right: 372, bottom: 450 }, bounds, menu, align: "end", pointer: { x: 250, y: 420 } });
    expect(p.arrowX).toBe(250 - p.left);
    const q = placeMenu({ bubble: { left: 0, top: 400, right: 20, bottom: 450 }, bounds, menu, align: "start" });
    expect(q.arrowX).toBeGreaterThanOrEqual(16);
    expect(q.arrowX).toBeLessThanOrEqual(menu.width - 16);
  });
  test("a menu wider than the bounds starts at the margin", () => {
    const p = placeMenu({ bubble: { left: 18, top: 400, right: 300, bottom: 460 }, bounds: { ...bounds, right: 200 }, menu, align: "end" });
    expect(p.left).toBe(8);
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
