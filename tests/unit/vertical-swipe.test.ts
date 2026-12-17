// Regression & contract tests for vertical swipe (↑ / ↓) on long overflowing cards.
// Covers high-DPR subpixel scroll bounds, boundary swipe arbitration, scroll-to-swipe handoff,
// accidental-commit protection (allowFlick: false on handoff), reverse-to-scroll cancellation,
// desktop mouse bypass, tap preservation, and CSS touch-action invariants.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GestureTracker, type EdgeAvailability, type GestureEvent } from "../../src/client/gestures";
import { bindPointer, decideCardGesture, SCROLL_EDGE_EPS, verticalScrollRoom, type PointerInfo } from "../../src/client/pointer";
import { ROOT } from "./helpers/client-source";

const ALL: EdgeAvailability = { right: true, left: true, up: true, down: true };
const THREE_OPT: EdgeAvailability = { right: true, left: true, up: true, down: false };
const TWO_OPT: EdgeAvailability = { right: true, left: true, up: false, down: false };

type Listener = (e: any) => void;

/** Minimal PointerEvent host + scrollable child for deterministic bindPointer testing. */
function makeCardHarness(opts: {
  edges: EdgeAvailability;
  scrollHeight: number;
  clientHeight: number;
  scrollTop?: number;
  /** Simulate high-DPR fractional clamping (e.g. 412px Android mobile @ 2.625x). */
  physicalMaxScroll?: number;
}) {
  const listeners = new Map<string, Listener[]>();
  let currentScrollTop = opts.scrollTop ?? 0;
  const maxAllowed = opts.physicalMaxScroll ?? Math.max(0, opts.scrollHeight - opts.clientHeight);

  const scroller: any = {
    isConnected: true,
    scrollHeight: opts.scrollHeight,
    clientHeight: opts.clientHeight,
    scrollWidth: 380,
    clientWidth: 380,
    get scrollTop() {
      return currentScrollTop;
    },
    set scrollTop(v: number) {
      currentScrollTop = Math.max(0, Math.min(maxAllowed, v));
    },
    closest(sel: string) {
      return sel === ".card-scroll" ? scroller : null;
    },
  };

  const target: any = {
    closest(sel: string) {
      if (sel === ".card-scroll") return scroller;
      return null;
    },
  };

  const cardEl: any = {
    addEventListener(type: string, fn: Listener) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    setPointerCapture() {},
  };

  let axisLock: "x" | null = null;
  let endCount = 0;
  const events: Array<{ ev: GestureEvent; info: PointerInfo }> = [];
  const edges = () => ({
    right: opts.edges.right,
    left: opts.edges.left,
    up: axisLock !== "x" && opts.edges.up,
    down: axisLock !== "x" && opts.edges.down,
  });

  const tracker = new GestureTracker({ edges, zoomable: false });
  bindPointer(
    cardEl as HTMLElement,
    tracker,
    (ev, _downTarget, info) => events.push({ ev, info }),
    {
      arbitrate: (t) => t.closest<HTMLElement>(".card-scroll"),
      canSwipe: (dir) => edges()[dir],
      onAxis: (ax) => {
        axisLock = ax;
      },
      onEnd: () => {
        endCount += 1;
      },
    },
  );

  const emit = (type: string, x: number, y: number, t: number, pointerType = "touch", pointerId = 1) => {
    const ev = {
      pointerId,
      pointerType,
      button: 0,
      clientX: x,
      clientY: y,
      timeStamp: t,
      target,
    };
    for (const fn of listeners.get(type) ?? []) fn(ev);
  };

  const drag = (points: Array<[number, number, number]>, pointerType = "touch", pointerId = 1) => {
    const [x0, y0, t0] = points[0]!;
    emit("pointerdown", x0, y0, t0, pointerType, pointerId);
    for (const [x, y, t] of points.slice(1)) emit("pointermove", x, y, t, pointerType, pointerId);
    const [xl, yl, tl] = points[points.length - 1]!;
    emit("pointerup", xl, yl, tl + 10, pointerType, pointerId);
  };

  return {
    scroller,
    events,
    emit,
    drag,
    getScrollTop: () => currentScrollTop,
    getAxisLock: () => axisLock,
    getEndCount: () => endCount,
  };
}

describe("verticalScrollRoom & decideCardGesture (pure high-DPR boundary helpers)", () => {
  test("ignores negligible subpixel overflow (<= SCROLL_EDGE_EPS) so vertical swipes fire immediately", () => {
    const subpixel = { scrollTop: 0, scrollHeight: 580 + SCROLL_EDGE_EPS, clientHeight: 580 };
    expect(verticalScrollRoom(subpixel, -40)).toBe(0);
    expect(verticalScrollRoom(subpixel, 40)).toBe(0);
    expect(decideCardGesture(0, -20, 8, subpixel)).toBe("swipe-y");
    expect(decideCardGesture(0, 20, 8, subpixel)).toBe("swipe-y");
  });

  test("handles fractional high-DPR scrollTop near bottom and top edges", () => {
    // Fractional high-DPR (~2.625x): scrollHeight - clientHeight = 241, physical scrollTop max ~239.62.
    const atBottomDpr = { scrollTop: 239.619, scrollHeight: 821, clientHeight: 580 };
    expect(verticalScrollRoom(atBottomDpr, -30)).toBe(0); // finger up -> swipe ↑
    expect(verticalScrollRoom(atBottomDpr, 30)).toBeGreaterThan(200); // finger down -> scroll up
    expect(decideCardGesture(0, -25, 8, atBottomDpr)).toBe("swipe-y");
    expect(decideCardGesture(0, 25, 8, atBottomDpr)).toBe("scroll");

    const atTopDpr = { scrollTop: 1.4, scrollHeight: 821, clientHeight: 580 };
    expect(verticalScrollRoom(atTopDpr, 30)).toBe(0); // finger down -> swipe ↓
    expect(verticalScrollRoom(atTopDpr, -30)).toBeGreaterThan(200); // finger up -> scroll down
    expect(decideCardGesture(0, 25, 8, atTopDpr)).toBe("swipe-y");
    expect(decideCardGesture(0, -25, 8, atTopDpr)).toBe("scroll");
  });

  test("preserves horizontal swipe dominance (|dx| > |dy| * 1.15) at any scroll position", () => {
    const mid = { scrollTop: 120, scrollHeight: 820, clientHeight: 580 };
    expect(decideCardGesture(3, 2, 8, mid)).toBe("pending");
    expect(decideCardGesture(30, 5, 8, mid)).toBe("swipe-x");
    expect(decideCardGesture(-30, -5, 8, mid)).toBe("swipe-x");
    expect(decideCardGesture(5, -30, 8, mid)).toBe("scroll");
    expect(decideCardGesture(5, 30, 8, mid)).toBe("scroll");
  });
});

describe("GestureTracker allowFlick option", () => {
  test("disabling flick requires full commitDistance (>= 80px) to commit", () => {
    const t = new GestureTracker({ edges: () => ALL, zoomable: false });
    // 60px in 32ms = 1.875 px/ms: commits with default allowFlick=true
    t.down(1, 200, 400, 0);
    t.move(1, 200, 370, 16);
    t.move(1, 200, 340, 32);
    expect(t.up(1, 200, 340, 32)).toMatchObject({ kind: "commit", dir: "up" });

    // Same fast 60px flick snaps back when allowFlick=false (scroll-to-swipe handoff guard)
    t.down(1, 200, 400, 100, { allowFlick: false });
    t.move(1, 200, 370, 116);
    t.move(1, 200, 340, 132);
    expect(t.up(1, 200, 340, 132)).toEqual({ kind: "snap-back" });

    // Pulling past commitDistance (>= 80px) still commits with allowFlick=false
    t.down(1, 200, 400, 200, { allowFlick: false });
    t.move(1, 200, 350, 220);
    t.move(1, 200, 310, 260);
    expect(t.up(1, 200, 310, 280)).toMatchObject({ kind: "commit", dir: "up" });
  });
});

describe("bindPointer scroll + vertical swipe arbitration", () => {
  test("long 3-option card at bottom immediately commits ↑ on drag and on fast flick", () => {
    const h = makeCardHarness({ edges: THREE_OPT, scrollHeight: 820, clientHeight: 580, scrollTop: 240 });
    h.drag([
      [200, 500, 0],
      [200, 480, 20],
      [200, 440, 40],
      [200, 390, 60],
    ]);
    expect(h.events.at(-1)?.ev).toMatchObject({ kind: "commit", dir: "up" });
    expect(h.getEndCount()).toBe(1);

    // Fast 60px flick at fractional high-DPR bottom
    const hFlick = makeCardHarness({
      edges: THREE_OPT,
      scrollHeight: 821,
      clientHeight: 580,
      scrollTop: 239.62,
      physicalMaxScroll: 239.62,
    });
    hFlick.drag([
      [200, 500, 0],
      [200, 470, 12],
      [200, 435, 24],
    ]);
    expect(hFlick.events.at(-1)?.ev).toMatchObject({ kind: "commit", dir: "up" });
  });

  test("long 4-option card at top (scrollTop = 0) immediately commits ↓", () => {
    const h = makeCardHarness({ edges: ALL, scrollHeight: 820, clientHeight: 580, scrollTop: 0 });
    h.drag([
      [200, 300, 0],
      [200, 330, 20],
      [200, 395, 50],
    ]);
    expect(h.events.at(-1)?.ev).toMatchObject({ kind: "commit", dir: "down" });
    expect(h.getScrollTop()).toBe(0);
  });

  test("dragging UP from scrollTop = 0 scrolls content smoothly without committing or tapping", () => {
    const h = makeCardHarness({ edges: THREE_OPT, scrollHeight: 820, clientHeight: 580, scrollTop: 0 });
    h.drag([
      [200, 500, 0],
      [200, 488, 16],
      [200, 430, 48],
      [200, 380, 80],
    ]);
    expect(h.getScrollTop()).toBe(120);
    expect(h.events.some((x) => x.ev.kind === "commit" || x.ev.kind === "tap")).toBe(false);
    expect(h.getEndCount()).toBe(1);
  });

  test("continuous upward pull past bottom seamlessly hands off and commits ↑ after >= 80px pull", () => {
    // Small 30px overflow (common on 412x915 with image + 3 paragraphs + 3 options)
    const h = makeCardHarness({ edges: THREE_OPT, scrollHeight: 610, clientHeight: 580, scrollTop: 0 });
    h.drag([
      [200, 520, 0],
      [200, 500, 20],
      [200, 470, 40],
      [200, 430, 60],
      [200, 380, 90],
    ]);
    expect(h.getScrollTop()).toBe(30);
    expect(h.events.at(-1)?.ev).toMatchObject({ kind: "commit", dir: "up" });
  });

  test("fast reading flick that crosses bottom by < 80px snaps back without accidental commit or tap", () => {
    const h = makeCardHarness({ edges: THREE_OPT, scrollHeight: 680, clientHeight: 580, scrollTop: 0 });
    // Scrolls 100px to bottom, then overshoots by 55px quickly (< 80px commitDistance)
    h.drag([
      [200, 600, 0],
      [200, 540, 12],
      [200, 490, 24],
      [200, 445, 36],
    ]);
    expect(h.getScrollTop()).toBe(100);
    expect(h.events.some((x) => x.ev.kind === "commit" || x.ev.kind === "tap")).toBe(false);
    expect(h.events.at(-1)?.ev).toEqual({ kind: "snap-back" });
    expect(h.events.at(-1)?.info.maxTravel).toBe(Infinity);
  });

  test("tiny handoff (< tapTravel) followed by release snaps back and NEVER triggers a tap", () => {
    const h = makeCardHarness({ edges: THREE_OPT, scrollHeight: 620, clientHeight: 580, scrollTop: 0 });
    h.drag([
      [200, 500, 0],
      [200, 460, 20],
      [200, 456, 40],
    ]);
    expect(h.getScrollTop()).toBe(40);
    expect(h.events.some((x) => x.ev.kind === "tap" || x.ev.kind === "commit")).toBe(false);
    expect(h.events.at(-1)?.ev).toEqual({ kind: "snap-back" });
  });

  test("reversing direction mid-handoff snaps back and resumes scrolling up cleanly", () => {
    const h = makeCardHarness({ edges: THREE_OPT, scrollHeight: 620, clientHeight: 580, scrollTop: 0 });
    h.emit("pointerdown", 200, 500, 0);
    h.emit("pointermove", 200, 450, 20); // scrolls 40 -> bottom, 10px handoff up
    h.emit("pointermove", 200, 430, 40); // 30px pull up
    expect(h.events.some((x) => x.ev.kind === "drag" && x.ev.view.dir === "up")).toBe(true);
    // Reverse downward past origin (460) to 485 -> should cancel swipe and scroll back up 25px (40 -> 15)
    h.emit("pointermove", 200, 485, 60);
    h.emit("pointerup", 200, 485, 80);
    expect(h.getScrollTop()).toBe(15);
    expect(h.events.some((x) => x.ev.kind === "commit")).toBe(false);
  });

  test("2-option card (no ↑ / ↓ choices) stops cleanly at scroll boundary without wall-bounce handoff", () => {
    const h = makeCardHarness({ edges: TWO_OPT, scrollHeight: 620, clientHeight: 580, scrollTop: 0 });
    h.drag([
      [200, 500, 0],
      [200, 450, 20],
      [200, 350, 60],
    ]);
    expect(h.getScrollTop()).toBe(40);
    expect(h.events.some((x) => x.ev.kind === "drag" || x.ev.kind === "wall-bounce" || x.ev.kind === "commit")).toBe(false);
  });

  test("horizontal swipe and tap inside overflowing .card-scroll stay intact", () => {
    const hRight = makeCardHarness({ edges: ALL, scrollHeight: 820, clientHeight: 580, scrollTop: 100 });
    hRight.drag([
      [200, 400, 0],
      [230, 404, 20],
      [310, 408, 60],
    ]);
    expect(hRight.events.at(-1)?.ev).toMatchObject({ kind: "commit", dir: "right" });
    expect(hRight.getAxisLock()).toBeNull();

    const hTap = makeCardHarness({ edges: ALL, scrollHeight: 820, clientHeight: 580, scrollTop: 100 });
    hTap.drag([
      [200, 400, 0],
      [202, 401, 40],
    ]);
    expect(hTap.events.at(-1)?.ev).toEqual({ kind: "tap" });
  });

  test("desktop mouse drag on overflowing card swipes vertically immediately without scroll interception", () => {
    const h = makeCardHarness({ edges: ALL, scrollHeight: 820, clientHeight: 580, scrollTop: 0 });
    h.drag(
      [
        [200, 500, 0],
        [200, 450, 20],
        [200, 390, 50],
      ],
      "mouse",
    );
    expect(h.events.at(-1)?.ev).toMatchObject({ kind: "commit", dir: "up" });
    expect(h.getScrollTop()).toBe(0);
  });
});

describe("CSS touch-action & overscroll invariants for .card-scroll", () => {
  test("overflowing .card-scroll uses touch-action: none and overscroll-behavior-y: contain (never pan-y hijack)", () => {
    const cardCss = readFileSync(join(ROOT, "src/client/styles/04-card.css"), "utf8");
    const polishCss = readFileSync(join(ROOT, "src/client/styles/51-integrated-polish.css"), "utf8");
    const cardBlocks = [...cardCss.matchAll(/\.card\[data-overflow="true"\]\s+\.card-scroll\s*\{[^}]+\}/g)].map((m) => m[0]);
    const polishBlocks = [...polishCss.matchAll(/card\[data-overflow="true"\]\s+\.card-scroll\s*\{[^}]+\}/g)].map((m) => m[0]);
    const cardAll = cardBlocks.join("\n");
    const polishAll = polishBlocks.join("\n");
    expect(cardAll).toContain("touch-action: none;");
    expect(cardAll).toContain("overscroll-behavior-y: contain;");
    expect(cardAll).not.toContain("touch-action: pan-y");
    expect(polishAll).toContain("touch-action: none;");
    expect(polishAll).toContain("overscroll-behavior-y: contain;");
    expect(polishAll).not.toContain("touch-action: pan-y");
  });
});
