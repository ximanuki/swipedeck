import { describe, expect, test } from "bun:test";
import { classifyDirection, GestureTracker, isTap, resolveDrag, rubberBand, type EdgeAvailability } from "../../src/client/gestures";
import { rotatedFillArea, shouldRotate } from "../../src/client/fullscreen";

const ALL: EdgeAvailability = { right: true, left: true, up: true, down: true };
const NO_DOWN: EdgeAvailability = { right: true, left: true, up: true, down: false };

function drag(t: GestureTracker, path: Array<[number, number]>, dt = 16) {
  let time = 0;
  const [x0, y0] = path[0]!;
  const evs = [t.down(1, x0, y0, time)];
  for (const [x, y] of path.slice(1)) {
    time += dt;
    evs.push(t.move(1, x, y, time));
  }
  const [xl, yl] = path[path.length - 1]!;
  evs.push(t.up(1, xl, yl, time + dt));
  return evs;
}

function line(dx: number, dy: number, steps = 10): Array<[number, number]> {
  return Array.from({ length: steps + 1 }, (_, i) => [200 + (dx * i) / steps, 400 + (dy * i) / steps] as [number, number]);
}

describe("pure helpers", () => {
  test("direction classification", () => {
    expect(classifyDirection(10, 2)).toBe("right");
    expect(classifyDirection(-10, 2)).toBe("left");
    expect(classifyDirection(1, -9)).toBe("up");
    expect(classifyDirection(1, 9)).toBe("down");
  });
  test("tap = travel < 8px and < 350ms", () => {
    expect(isTap(7.9, 349)).toBe(true);
    expect(isTap(8, 100)).toBe(false);
    expect(isTap(2, 350)).toBe(false);
  });
  test("rubber band never reaches 28px", () => {
    for (const d of [10, 50, 200, 2000, -2000]) expect(Math.abs(rubberBand(d, 28))).toBeLessThan(28);
    expect(rubberBand(0, 28)).toBe(0);
  });
  test("wall drag is clamped on both axes", () => {
    const v = resolveDrag(40, 400, NO_DOWN);
    expect(v.wall).toBe(true);
    expect(v.dir).toBe("down");
    expect(Math.abs(v.y)).toBeLessThanOrEqual(28);
    expect(Math.abs(v.x)).toBeLessThanOrEqual(28);
    expect(v.locked).toBe(false);
  });
  test("lock at 80px", () => {
    expect(resolveDrag(79, 0, ALL).locked).toBe(false);
    expect(resolveDrag(80, 0, ALL).locked).toBe(true);
  });
  test("fullscreen rotation rule (Item #658: auto-rotation disabled by default)", () => {
    expect(shouldRotate(16 / 9, 412, 915)).toBe(false);
    expect(shouldRotate(16 / 9, 412, 780)).toBe(false);
    expect(shouldRotate(16 / 9, 390, 844)).toBe(false);
    expect(shouldRotate(1.2, 412, 915)).toBe(false);
    expect(shouldRotate(9 / 16, 412, 915)).toBe(false);
    expect(shouldRotate(16 / 9, 915, 412)).toBe(false);
    // Manual rotated fill bounding box vs the compact card (74% x 72% of a ~715px arena).
    expect(rotatedFillArea(412, 915) / (412 * 0.74 * 715 * 0.72)).toBeGreaterThan(2.2);
  });
});

describe("GestureTracker (compact card)", () => {
  test("tap", () => {
    const t = new GestureTracker({ edges: () => ALL, zoomable: false });
    const evs = drag(t, [[100, 100], [103, 102]]);
    expect(evs.at(-1)).toEqual({ kind: "tap" });
  });
  test("slow tap (>= 350ms) is not a tap", () => {
    const t = new GestureTracker({ edges: () => ALL, zoomable: false });
    t.down(1, 0, 0, 0);
    expect(t.up(1, 1, 1, 400).kind).toBe("snap-back");
  });
  test("commit right after >= 80px with a single lock tick", () => {
    const t = new GestureTracker({ edges: () => ALL, zoomable: false });
    const evs = drag(t, line(160, 10, 16), 40);
    const locks = evs.filter((e) => e.kind === "drag" && e.lockChanged);
    expect(locks).toHaveLength(1);
    expect(evs.at(-1)).toMatchObject({ kind: "commit", dir: "right" });
  });
  test("short slow drag snaps back", () => {
    const t = new GestureTracker({ edges: () => ALL, zoomable: false });
    expect(drag(t, line(0, -40, 10), 60).at(-1)!.kind).toBe("snap-back");
  });
  test("pulling back quickly across the threshold cancels rather than firing a reverse flick", () => {
    const tracker = new GestureTracker({ edges: () => ALL, zoomable: false });
    tracker.down(1, 200, 400, 0);
    tracker.move(1, 93, 400, 16);
    expect(tracker.move(1, 140, 400, 22)).toMatchObject({ kind: "drag", view: { returning: true } });
    expect(tracker.up(1, 140, 400, 25).kind).toBe("snap-back");
    expect(drag(tracker, line(-60, 0, 4), 8).at(-1)?.kind).toBe("commit");
  });
  test("a flick must still be moving outward on release", () => {
    const tracker = new GestureTracker({ edges: () => ALL, zoomable: false });
    tracker.down(1, 0, 0, 0);
    tracker.move(1, 66, 0, 12);
    expect(tracker.up(1, 64, 0, 460).kind).toBe("snap-back");
  });
  test("fast flick commits from 48px", () => {
    const t = new GestureTracker({ edges: () => ALL, zoomable: false });
    expect(drag(t, line(-60, 0, 4), 8).at(-1)).toMatchObject({ kind: "commit", dir: "left" });
  });
  test("drag toward a null edge bounces, never commits, stays within 28px", () => {
    const t = new GestureTracker({ edges: () => NO_DOWN, zoomable: false });
    const evs = drag(t, line(0, 300, 20), 30);
    const drags = evs.filter((e) => e.kind === "drag") as Array<Extract<(typeof evs)[number], { kind: "drag" }>>;
    expect(drags.every((d) => Math.abs(d.view.y) <= 28 && d.view.wall)).toBe(true);
    expect(drags.filter((d) => d.bump)).toHaveLength(1);
    expect(evs.at(-1)).toEqual({ kind: "wall-bounce", dir: "down" });
    expect(evs.some((e) => e.kind === "commit")).toBe(false);
  });
  test("pinch is ignored on the compact card", () => {
    const t = new GestureTracker({ edges: () => ALL, zoomable: false });
    t.down(1, 100, 100, 0);
    expect(t.down(2, 200, 200, 5).kind).toBe("none");
  });
});

describe("GestureTracker (fullscreen pinch protection)", () => {
  test("pinch zooms within 1.0–3.5 and then a 1-finger drag pans instead of swiping", () => {
    const t = new GestureTracker({ edges: () => ALL, zoomable: true });
    t.down(1, 150, 400, 0);
    t.down(2, 250, 400, 10);
    let ev = t.move(2, 450, 400, 30); // dist 100 -> 300 => 3x
    expect(ev).toMatchObject({ kind: "zoom", zoomed: true });
    expect(t.scale).toBeCloseTo(3, 5);
    ev = t.move(2, 1000, 400, 40);
    expect(t.scale).toBe(3.5);
    t.up(2, 1000, 400, 50);
    t.up(1, 150, 400, 60);
    expect(t.isZoomed).toBe(true);
    // 1-finger drag of 200px while zoomed: pans, never commits.
    const evs = drag(t, line(200, 0, 10), 16);
    expect(evs.some((e) => e.kind === "commit" || e.kind === "drag")).toBe(false);
    expect(evs.filter((e) => e.kind === "zoom").length).toBeGreaterThan(3);
    expect(t.panX).not.toBe(0);
  });
  test("lifting one finger mid-pinch continues as pan, not swipe", () => {
    const t = new GestureTracker({ edges: () => ALL, zoomable: true });
    t.down(1, 100, 400, 0);
    t.down(2, 200, 400, 5);
    t.move(2, 300, 400, 20);
    t.up(2, 300, 400, 30);
    const e1 = t.move(1, 300, 400, 40);
    expect(e1.kind).toBe("zoom");
    expect(t.up(1, 300, 400, 50).kind).toBe("zoom");
  });
  test("pinch back below 1.08 snaps to 1.0x", () => {
    const t = new GestureTracker({ edges: () => ALL, zoomable: true });
    t.down(1, 100, 400, 0);
    t.down(2, 200, 400, 5);
    t.move(2, 205, 400, 20);
    t.up(2, 205, 400, 30);
    expect(t.up(1, 100, 400, 40)).toMatchObject({ kind: "zoom", scale: 1, zoomed: false });
  });
  test("double-tap while zoomed resets to 1.0x", () => {
    const t = new GestureTracker({ edges: () => ALL, zoomable: true });
    t.down(1, 100, 400, 0);
    t.down(2, 200, 400, 5);
    t.move(2, 400, 400, 20);
    t.up(2, 400, 400, 30);
    t.up(1, 100, 400, 40);
    t.down(1, 50, 50, 1000);
    t.up(1, 50, 50, 1050);
    t.down(1, 50, 50, 1150);
    expect(t.up(1, 50, 50, 1200).kind).toBe("double-tap");
    expect(t.scale).toBe(1);
  });
  test("at 1.0x, fullscreen drags still swipe (>= 80px commits)", () => {
    const t = new GestureTracker({ edges: () => ALL, zoomable: true });
    expect(drag(t, line(0, -120, 12), 30).at(-1)).toMatchObject({ kind: "commit", dir: "up" });
  });
});
