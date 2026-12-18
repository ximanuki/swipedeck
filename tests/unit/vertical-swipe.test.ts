// Regression & contract tests for vertical swipe (↑ / ↓) on long overflowing cards.
// Covers high-DPR subpixel scroll bounds, boundary swipe arbitration, scroll-to-swipe handoff,
// accidental-commit protection (allowFlick: false on handoff), reverse-to-scroll cancellation,
// desktop mouse bypass, tap preservation, and CSS touch-action invariants.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GestureTracker, type EdgeAvailability, type GestureEvent } from "../../src/client/gestures";
import {
  bindPointer,
  COAST_TAP_SUPPRESS_VELOCITY,
  decideCardGesture,
  SCROLL_EDGE_EPS,
  verticalScrollRoom,
  type PointerInfo,
} from "../../src/client/pointer";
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
  zoomable?: boolean;
  skip?: (target: any, e: any) => boolean;
  scrollOnly?: (target: any, e: any) => boolean;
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
    contains(node: any) {
      return node === scroller || node?.inScroller === true;
    },
  };

  const makeTarget = (extra: { inScroller?: boolean; inCard?: boolean; matches?: string[]; id?: string } = {}) => {
    const inScroller = extra.inScroller ?? true;
    const inCard = extra.inCard ?? true;
    const matches = extra.matches ?? [];
    const node: any = {
      id: extra.id ?? "default",
      isConnected: true,
      inScroller,
      inCard,
      closest(sel: string) {
        if (sel === ".card-scroll") return inScroller ? scroller : null;
        for (const m of matches) {
          if (sel.includes(m)) return node;
        }
        return null;
      },
    };
    return node;
  };

  const target = makeTarget({ inScroller: true, id: "body" });

  const cardEl: any = {
    isConnected: true,
    addEventListener(type: string, fn: Listener) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type: string, fn: Listener) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    contains(node: any) {
      return node === cardEl || node === scroller || node?.inCard === true;
    },
    setPointerCapture() {},
  };

  let axisLock: "x" | null = null;
  let downCount = 0;
  let endCount = 0;
  const downTargets: any[] = [];
  const events: Array<{ ev: GestureEvent; downTarget: HTMLElement | null; info: PointerInfo }> = [];
  const edges = () => ({
    right: opts.edges.right,
    left: opts.edges.left,
    up: axisLock !== "x" && opts.edges.up,
    down: axisLock !== "x" && opts.edges.down,
  });

  const tracker = new GestureTracker({ edges, zoomable: opts.zoomable ?? false });
  const unbind = bindPointer(
    cardEl as HTMLElement,
    tracker,
    (ev, downTarget, info) => events.push({ ev, downTarget, info }),
    {
      skip: opts.skip,
      arbitrate: (t) => t.closest<HTMLElement>(".card-scroll"),
      scrollOnly: opts.scrollOnly,
      canSwipe: (dir) => edges()[dir],
      onAxis: (ax) => {
        axisLock = ax;
      },
      onDown: (t) => {
        downCount += 1;
        downTargets.push(t);
      },
      onEnd: () => {
        endCount += 1;
      },
    },
  );

  const emit = (
    type: string,
    x: number,
    y: number,
    t: number,
    pointerType = "touch",
    pointerId = 1,
    extra: { target?: any; button?: number } = {},
  ) => {
    const ev = {
      pointerId,
      pointerType,
      button: extra.button ?? 0,
      clientX: x,
      clientY: y,
      timeStamp: t,
      target: extra.target ?? target,
    };
    for (const fn of listeners.get(type) ?? []) fn(ev);
  };

  const emitClick = (clickTarget: any = target) => {
    let prevented = false;
    let stopped = false;
    const ev = {
      target: clickTarget,
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
    };
    for (const fn of listeners.get("click") ?? []) fn(ev);
    return { prevented, stopped };
  };

  const drag = (points: Array<[number, number, number]>, pointerType = "touch", pointerId = 1, extra: { target?: any } = {}) => {
    const [x0, y0, t0] = points[0]!;
    emit("pointerdown", x0, y0, t0, pointerType, pointerId, extra);
    for (const [x, y, t] of points.slice(1)) emit("pointermove", x, y, t, pointerType, pointerId, extra);
    const [xl, yl, tl] = points[points.length - 1]!;
    emit("pointerup", xl, yl, tl + 10, pointerType, pointerId, extra);
  };

  return {
    cardEl,
    scroller,
    target,
    makeTarget,
    events,
    emit,
    emitClick,
    drag,
    unbind,
    getScrollTop: () => currentScrollTop,
    getAxisLock: () => axisLock,
    getDownCount: () => downCount,
    getDownTargets: () => downTargets,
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

describe("PR #31 audit regressions (P1-1, P1-2, P1-3, P2-1, P2-2)", () => {
  test("P1-1 Case A: unread 3-opt top +10px downward thumb roll then upward read scrolls without committing ↑", () => {
    const h = makeCardHarness({ edges: THREE_OPT, scrollHeight: 714, clientHeight: 580, scrollTop: 0 });
    h.drag([
      [206, 500, 0],
      [206, 510, 16], // +10px down roll at scrollTop=0 enters swipe-y (down wall)
      [206, 485, 32], // reverses past origin (500) -> cancels swipe-y, switches to scroll
      [206, 430, 56],
      [206, 380, 80], // -120px from origin
    ]);
    expect(h.events.some((x) => x.ev.kind === "commit")).toBe(false);
    expect(h.getScrollTop()).toBe(120);
    expect(h.getEndCount()).toBe(1);
  });

  test("P1-1 Case B: 4-opt top ↓ preview (+25px) pulled back up scrolls body without committing ↑", () => {
    const h = makeCardHarness({ edges: ALL, scrollHeight: 1162, clientHeight: 580, scrollTop: 0 });
    h.emit("pointerdown", 206, 480, 0);
    h.emit("pointermove", 206, 505, 20); // +25px down preview
    expect(h.events.some((x) => x.ev.kind === "drag" && x.ev.view.dir === "down")).toBe(true);
    h.emit("pointermove", 206, 460, 40); // reversed past origin (480) -> snap-back & scroll 20px
    h.emit("pointermove", 206, 370, 80); // scroll to 110px
    h.emit("pointerup", 206, 370, 96);
    expect(h.events.some((x) => x.ev.kind === "commit")).toBe(false);
    expect(h.events.some((x) => x.ev.kind === "snap-back" && x.info.maxTravel === Infinity)).toBe(true);
    expect(h.getScrollTop()).toBe(110);
  });

  test("P1-1 Case C: 4-opt bottom ↑ preview (-25px) pulled back down scrolls up without committing ↓", () => {
    const h = makeCardHarness({ edges: ALL, scrollHeight: 1162, clientHeight: 580, scrollTop: 582 });
    h.emit("pointerdown", 206, 420, 0);
    h.emit("pointermove", 206, 395, 20); // -25px up preview
    expect(h.events.some((x) => x.ev.kind === "drag" && x.ev.view.dir === "up")).toBe(true);
    h.emit("pointermove", 206, 445, 40); // reversed past origin (420) -> snap-back & scroll up 25px
    h.emit("pointermove", 206, 530, 80); // scroll up 110px (582 -> 472)
    h.emit("pointerup", 206, 530, 96);
    expect(h.events.some((x) => x.ev.kind === "commit")).toBe(false);
    expect(h.events.some((x) => x.ev.kind === "snap-back" && x.info.maxTravel === Infinity)).toBe(true);
    expect(h.getScrollTop()).toBe(472);
  });

  test("P1-2: tapping during momentum coasting stops scroll and blocks tap + recoverableTap + click; next tap works", () => {
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;
    let nextId = 1;
    const frames = new Map<number, FrameRequestCallback>();
    let cancelled = 0;
    (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    };
    (globalThis as any).cancelAnimationFrame = (id: number) => {
      if (frames.delete(id)) cancelled += 1;
    };

    try {
      const h = makeCardHarness({ edges: ALL, scrollHeight: 1162, clientHeight: 580, scrollTop: 100 });
      // Fast upward flick starts coasting
      h.drag([
        [206, 560, 0],
        [206, 490, 18],
        [206, 420, 36],
      ]);
      expect(frames.size).toBe(1);
      // Advance 1 coast frame so scroller is actively coasting
      const [id1, cb1] = [...frames.entries()][0]!;
      frames.delete(id1);
      cb1(performance.now() + 16);
      const scrollDuringCoast = h.getScrollTop();
      expect(scrollDuringCoast).toBeGreaterThan(240);
      expect(frames.size).toBe(1);

      // Tap while coasting -> stops coasting, NEVER emits tap, blocks recoverableTap & click
      h.events.length = 0;
      const optLeft = h.makeTarget({ inScroller: true, id: "opt-left" });
      h.emit("pointerdown", 206, 500, 100, "touch", 2, { target: optLeft });
      expect(cancelled).toBe(1);
      expect(frames.size).toBe(0);
      h.emit("pointerup", 206, 500, 125, "touch", 2, { target: optLeft });
      expect(h.events.some((x) => x.ev.kind === "tap")).toBe(false);
      expect(h.events.at(-1)?.ev).toEqual({ kind: "snap-back" });
      expect(h.events.at(-1)?.info.maxTravel).toBe(Infinity);
      const clickWhileStopping = h.emitClick(optLeft);
      expect(clickWhileStopping.prevented).toBe(true);
      expect(clickWhileStopping.stopped).toBe(true);

      // Subsequent normal tap after coasting stopped works cleanly
      h.events.length = 0;
      h.emit("pointerdown", 206, 500, 260, "touch", 3, { target: optLeft });
      h.emit("pointerup", 206, 500, 285, "touch", 3, { target: optLeft });
      expect(h.events.at(-1)?.ev).toEqual({ kind: "tap" });
      expect(h.events.at(-1)?.downTarget).toBe(optLeft);
      const clickAfterStop = h.emitClick(optLeft);
      expect(clickAfterStop.prevented).toBe(false);

      // Dragging horizontally while coasting still commits →
      h.drag([
        [206, 560, 400],
        [206, 490, 418],
        [206, 420, 436],
      ]);
      expect(frames.size).toBe(1);
      h.events.length = 0;
      h.drag([
        [180, 500, 500],
        [230, 502, 520],
        [300, 504, 550],
      ]);
      expect(h.events.at(-1)?.ev).toMatchObject({ kind: "commit", dir: "right" });
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    }
  });

  test("P1-3(a): 2nd finger outside .card-scroll is ignored before onDown while 1st finger scrolls", () => {
    const h = makeCardHarness({ edges: ALL, scrollHeight: 1162, clientHeight: 580, scrollTop: 0 });
    const bodyTarget = h.makeTarget({ inScroller: true, id: "body" });
    const gapTarget = h.makeTarget({ inScroller: false, id: "bottom-gap" });

    // Finger 1 enters scroll mode (live deleted, arb retains pointer 1)
    h.emit("pointerdown", 206, 520, 0, "touch", 1, { target: bodyTarget });
    h.emit("pointermove", 206, 450, 30, "touch", 1, { target: bodyTarget });
    expect(h.getScrollTop()).toBe(70);
    expect(h.getDownCount()).toBe(1);

    // Finger 2 drags right +120px on bottom-row gap outside .card-scroll
    h.emit("pointerdown", 134, 829, 40, "touch", 2, { target: gapTarget });
    h.emit("pointermove", 194, 829, 60, "touch", 2, { target: gapTarget });
    h.emit("pointermove", 254, 829, 80, "touch", 2, { target: gapTarget });
    h.emit("pointerup", 254, 829, 90, "touch", 2, { target: gapTarget });

    expect(h.getDownCount()).toBe(1);
    expect(h.events.some((x) => x.ev.kind === "commit" || x.ev.kind === "drag")).toBe(false);

    // Finger 1 finishes scrolling cleanly
    h.emit("pointerup", 206, 450, 110, "touch", 1, { target: bodyTarget });
    expect(h.getEndCount()).toBe(1);
  });

  test("P1-3(b): ignored 2nd finger cannot clobber 1st finger's downTarget", () => {
    const h = makeCardHarness({ edges: ALL, scrollHeight: 1162, clientHeight: 580, scrollTop: 0 });
    const optUp = h.makeTarget({ inScroller: true, id: "opt-up" });
    const optLeft = h.makeTarget({ inScroller: true, id: "opt-left" });

    h.emit("pointerdown", 200, 400, 0, "touch", 1, { target: optUp });
    h.emit("pointerdown", 120, 450, 20, "touch", 2, { target: optLeft });
    h.emit("pointerup", 120, 450, 35, "touch", 2, { target: optLeft });
    h.emit("pointerup", 200, 400, 50, "touch", 1, { target: optUp });

    const taps = h.events.filter((x) => x.ev.kind === "tap");
    expect(taps).toHaveLength(1);
    expect(taps[0]?.downTarget).toBe(optUp);
    expect(h.getDownCount()).toBe(1);
    expect(h.getEndCount()).toBe(1);
  });

  test("P1-3(zoomable): zoomable surfaces (fullscreen) still accept 2-finger pinch", () => {
    const h = makeCardHarness({ edges: ALL, scrollHeight: 580, clientHeight: 580, zoomable: true });
    const stage = h.makeTarget({ inScroller: false, id: "stage" });
    h.emit("pointerdown", 150, 300, 0, "touch", 1, { target: stage });
    h.emit("pointerdown", 250, 300, 10, "touch", 2, { target: stage });
    h.emit("pointermove", 100, 300, 30, "touch", 1, { target: stage });
    h.emit("pointermove", 300, 300, 30, "touch", 2, { target: stage });
    expect(h.events.some((x) => x.ev.kind === "zoom" && x.ev.scale > 1.2)).toBe(true);
  });

  test("P2-1: scrollOnly targets scroll .card-scroll vertically, suppress post-drag click, and pass normal taps & horizontal gestures through", () => {
    const h = makeCardHarness({
      edges: ALL,
      scrollHeight: 900,
      clientHeight: 580,
      scrollTop: 0,
      skip: (t) => !!t.closest("a[href]"),
      scrollOnly: (t) => !!t.closest("a[href]"),
    });
    const link = h.makeTarget({ inScroller: true, matches: ["a[href]"], id: "inline-link" });

    // Normal tap (< tapTravel) leaves native click unsuppressed and emits no card gesture
    h.emit("pointerdown", 150, 300, 0, "touch", 1, { target: link });
    h.emit("pointerup", 151, 301, 40, "touch", 1, { target: link });
    expect(h.events).toHaveLength(0);
    expect(h.emitClick(link).prevented).toBe(false);
    expect(h.getEndCount()).toBe(1);

    // Vertical drag scrolls .card-scroll, suppresses click, and never starts a card swipe even past boundary
    h.drag(
      [
        [150, 400, 100],
        [150, 380, 120],
        [150, 260, 160],
      ],
      "touch",
      2,
      { target: link },
    );
    expect(h.getScrollTop()).toBe(140);
    expect(h.events).toHaveLength(0);
    expect(h.emitClick(link).prevented).toBe(true);

    // Horizontal drag yields cleanly to nested horizontal scroller (.card-links / wide .code-pre)
    const beforeH = h.getScrollTop();
    h.emit("pointerdown", 240, 300, 300, "touch", 3, { target: link });
    h.emit("pointermove", 200, 302, 320, "touch", 3, { target: link });
    h.emit("pointerup", 160, 302, 350, "touch", 3, { target: link });
    expect(h.getScrollTop()).toBe(beforeH);
    expect(h.events).toHaveLength(0);
    expect(h.getEndCount()).toBe(3);
  });

  test("P2-2: onDown is not called for skipped elements or non-primary mouse buttons, and disconnected scroller aborts applyScrollDelta", () => {
    const h = makeCardHarness({
      edges: ALL,
      scrollHeight: 620,
      clientHeight: 580,
      scrollTop: 0,
      skip: (t) => !!t.closest("[data-hold-confirm]"),
    });
    const holdBtn = h.makeTarget({ inScroller: false, matches: ["[data-hold-confirm]"], id: "hold-btn" });
    h.emit("pointerdown", 200, 800, 0, "touch", 1, { target: holdBtn });
    expect(h.getDownCount()).toBe(0);

    // Right-click does not call onDown
    h.emit("pointerdown", 200, 400, 10, "mouse", 2, { button: 2 });
    expect(h.getDownCount()).toBe(0);

    // Disconnected scroller mid-scroll does not mutate scrollTop or hand off to swipe
    h.emit("pointerdown", 200, 500, 100, "touch", 3);
    h.emit("pointermove", 200, 480, 120, "touch", 3); // enters scroll (scrollTop = 20)
    expect(h.getScrollTop()).toBe(20);
    expect(h.getDownCount()).toBe(1);
    h.scroller.isConnected = false;
    h.scroller.scrollHeight = 0;
    h.scroller.clientHeight = 0;
    h.emit("pointermove", 200, 350, 140, "touch", 3);
    h.emit("pointerup", 200, 350, 160, "touch", 3);
    expect(h.getScrollTop()).toBe(20);
    expect(h.events.some((x) => x.ev.kind === "drag" || x.ev.kind === "commit")).toBe(false);
    expect(h.getEndCount()).toBe(1);
  });

  test("R2-P1-1: slow momentum decay tail (< 0.15 px/ms) stops coasting on tap WITHOUT suppressing normal tap or click", () => {
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;
    let nextId = 1;
    const frames = new Map<number, FrameRequestCallback>();
    let cancelled = 0;
    (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    };
    (globalThis as any).cancelAnimationFrame = (id: number) => {
      if (frames.delete(id)) cancelled += 1;
    };

    try {
      const h = makeCardHarness({
        edges: ALL,
        scrollHeight: 1600,
        clientHeight: 580,
        scrollTop: 50,
        skip: (t) => !!t.closest("a[href]"),
        scrollOnly: (t) => !!t.closest("a[href]"),
      });
      // Moderate flick: ~0.45 px/ms initial velocity -> decays below 0.15 while still >= 0.04 (tail coasting)
      h.drag([
        [206, 520, 0],
        [206, 495, 40],
        [206, 470, 80],
      ]);
      expect(frames.size).toBe(1);

      // Step frames until velocity has decayed into the micro-tail (< COAST_TAP_SUPPRESS_VELOCITY but still >= 0.04)
      let now = performance.now();
      let stepped = 0;
      let lastDelta = Infinity;
      while (frames.size === 1 && stepped < 60) {
        const before = h.getScrollTop();
        const [id, cb] = [...frames.entries()][0]!;
        frames.delete(id);
        now += 16;
        cb(now);
        lastDelta = Math.abs(h.getScrollTop() - before);
        stepped += 1;
        // 0.15 px/ms * 16ms = 2.4 px/frame; stop once moving < 2.2 px/frame while coastRaf is still active
        if (lastDelta < COAST_TAP_SUPPRESS_VELOCITY * 16 - 0.2 && frames.size === 1) break;
      }
      expect(frames.size).toBe(1);
      expect(lastDelta).toBeLessThan(COAST_TAP_SUPPRESS_VELOCITY * 16);

      // Tapping an option in the micro-tail stops coasting AND emits a normal tap (never forces double-tap)
      h.events.length = 0;
      const optLeft = h.makeTarget({ inScroller: true, id: "opt-left" });
      h.emit("pointerdown", 206, 500, 500, "touch", 2, { target: optLeft });
      expect(cancelled).toBe(1);
      expect(frames.size).toBe(0);
      h.emit("pointerup", 206, 500, 525, "touch", 2, { target: optLeft });
      expect(h.events.at(-1)?.ev).toEqual({ kind: "tap" });
      expect(h.events.at(-1)?.downTarget).toBe(optLeft);
      expect(h.emitClick(optLeft).prevented).toBe(false);

      // Same check for scrollOnly (.inline-link) during micro-tail: native click is NOT suppressed
      h.drag([
        [206, 520, 600],
        [206, 495, 640],
        [206, 470, 680],
      ]);
      expect(frames.size).toBe(1);
      now = performance.now();
      for (let i = 0; i < 30 && frames.size === 1; i++) {
        const before = h.getScrollTop();
        const [id, cb] = [...frames.entries()][0]!;
        frames.delete(id);
        now += 16;
        cb(now);
        if (Math.abs(h.getScrollTop() - before) < COAST_TAP_SUPPRESS_VELOCITY * 16 - 0.2 && frames.size === 1) break;
      }
      expect(frames.size).toBe(1);
      const link = h.makeTarget({ inScroller: true, matches: ["a[href]"], id: "inline-link" });
      h.emit("pointerdown", 150, 300, 900, "touch", 3, { target: link });
      expect(frames.size).toBe(0);
      h.emit("pointerup", 150, 300, 925, "touch", 3, { target: link });
      expect(h.emitClick(link).prevented).toBe(false);
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    }
  });

  test("R2-P1-1: external scrollTop mutation immediately terminates coasting and leaves subsequent taps unsuppressed", () => {
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;
    let nextId = 1;
    const frames = new Map<number, FrameRequestCallback>();
    (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    };
    (globalThis as any).cancelAnimationFrame = (id: number) => {
      frames.delete(id);
    };

    try {
      const h = makeCardHarness({
        edges: ALL,
        scrollHeight: 1400,
        clientHeight: 580,
        scrollTop: 80,
        skip: (t) => !!t.closest("a[href]"),
        scrollOnly: (t) => !!t.closest("a[href]"),
      });
      // Fast flick launches high-speed coasting
      h.drag([
        [206, 560, 0],
        [206, 490, 18],
        [206, 420, 36],
      ]);
      expect(frames.size).toBe(1);
      const [id1, cb1] = [...frames.entries()][0]!;
      frames.delete(id1);
      cb1(performance.now() + 16);
      expect(h.getScrollTop()).toBeGreaterThan(220);
      expect(frames.size).toBe(1);

      // Case A: external scrollTop = 0 detected by next rAF step() -> terminates coasting, scrollTop stays 0
      h.scroller.scrollTop = 0;
      const [id2, cb2] = [...frames.entries()][0]!;
      frames.delete(id2);
      cb2(performance.now() + 32);
      expect(frames.size).toBe(0);
      expect(h.getScrollTop()).toBe(0);

      // Case B: external scrollTop = 0 followed immediately by tap BEFORE next rAF runs -> tap & click succeed
      h.drag([
        [206, 560, 200],
        [206, 490, 218],
        [206, 420, 236],
      ]);
      expect(frames.size).toBe(1);
      expect(h.getScrollTop()).toBeGreaterThan(100);
      h.scroller.scrollTop = 0;
      const link = h.makeTarget({ inScroller: true, matches: ["a[href]"], id: "inline-link" });
      h.emit("pointerdown", 150, 300, 260, "touch", 2, { target: link });
      expect(frames.size).toBe(0);
      h.emit("pointerup", 150, 300, 285, "touch", 2, { target: link });
      expect(h.emitClick(link).prevented).toBe(false);
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    }
  });

  test("R2-P1-2: pending press detached by cardEl.replaceChildren() releases cleanly via window capture, pointerdown failsafe, and window blur", () => {
    const origWindow = (globalThis as any).window;
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;
    const winListeners = new Map<string, Array<{ fn: Listener; capture: boolean }>>();
    const mockWin = {
      addEventListener(type: string, fn: Listener, capture = false) {
        const list = winListeners.get(type) ?? [];
        list.push({ fn, capture: Boolean(capture) });
        winListeners.set(type, list);
      },
      removeEventListener(type: string, fn: Listener, capture = false) {
        const list = winListeners.get(type);
        if (!list) return;
        const idx = list.findIndex((item) => item.fn === fn && item.capture === Boolean(capture));
        if (idx >= 0) list.splice(idx, 1);
      },
    };
    const emitWin = (type: string, ev: any = {}) => {
      for (const { fn } of [...(winListeners.get(type) ?? [])]) fn(ev);
    };
    let nextId = 1;
    const frames = new Map<number, FrameRequestCallback>();
    (globalThis as any).window = mockWin;
    (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    };
    (globalThis as any).cancelAnimationFrame = (id: number) => {
      frames.delete(id);
    };

    try {
      const h = makeCardHarness({ edges: ALL, scrollHeight: 1162, clientHeight: 580, scrollTop: 0 });
      const oldOpt = h.makeTarget({ inScroller: true, id: "old-opt" });
      const outside = h.makeTarget({ inScroller: false, inCard: false, id: "outside-header" });

      // 1. Finger 1 starts pending press on oldOpt; in-flight sync runs cardEl.replaceChildren() (detaches oldOpt & scroller)
      h.emit("pointerdown", 200, 700, 0, "touch", 1, { target: oldOpt });
      expect(h.getDownCount()).toBe(1);
      oldOpt.isConnected = false;
      h.scroller.isConnected = false;

      // Finger 1 moves off-card to (15, 15) and lifts -> window capture pointerup catches it without committing or deadlocking
      emitWin("pointerup", { pointerId: 1, pointerType: "touch", button: 0, clientX: 15, clientY: 15, timeStamp: 120, target: outside });
      expect(h.events.some((x) => x.ev.kind === "commit" || x.ev.kind === "tap")).toBe(false);
      expect(h.getEndCount()).toBe(1);

      // Reconnect fresh scroller/opt after rebuild -> subsequent tap & right swipe both succeed cleanly
      h.scroller.isConnected = true;
      const newOpt = h.makeTarget({ inScroller: true, id: "new-opt" });
      h.events.length = 0;
      h.emit("pointerdown", 200, 700, 200, "touch", 2, { target: newOpt });
      h.emit("pointerup", 200, 700, 230, "touch", 2, { target: newOpt });
      expect(h.events.at(-1)?.ev).toEqual({ kind: "tap" });
      expect(h.events.at(-1)?.downTarget).toBe(newOpt);
      expect(h.getEndCount()).toBe(2);

      h.events.length = 0;
      h.drag(
        [
          [160, 460, 300],
          [220, 462, 320],
          [304, 464, 350],
        ],
        "touch",
        3,
        { target: newOpt },
      );
      expect(h.events.at(-1)?.ev).toMatchObject({ kind: "commit", dir: "right" });
      expect(h.getEndCount()).toBe(3);

      // 2. Failsafe: even if pointerup never arrived after detachment, next pointerdown prunes stale disconnected pointer
      const staleOpt = h.makeTarget({ inScroller: true, id: "stale-opt" });
      h.emit("pointerdown", 200, 700, 400, "touch", 4, { target: staleOpt });
      staleOpt.isConnected = false;
      h.events.length = 0;
      h.emit("pointerdown", 200, 700, 460, "touch", 5, { target: newOpt });
      h.emit("pointerup", 200, 700, 490, "touch", 5, { target: newOpt });
      expect(h.events.at(-1)?.ev).toEqual({ kind: "tap" });
      expect(h.events.at(-1)?.downTarget).toBe(newOpt);

      // 3. window blur cancels active press AND active momentum coasting
      h.drag(
        [
          [206, 560, 600],
          [206, 490, 618],
          [206, 420, 636],
        ],
        "touch",
        6,
        { target: newOpt },
      );
      expect(frames.size).toBe(1);
      h.emit("pointerdown", 200, 700, 700, "touch", 7, { target: newOpt });
      const endsBeforeBlur = h.getEndCount();
      emitWin("blur", {});
      expect(frames.size).toBe(0);
      expect(h.getEndCount()).toBe(endsBeforeBlur + 1);

      // 4. unbind() removes all window listeners cleanly
      expect((winListeners.get("pointerup")?.length ?? 0) + (winListeners.get("pointercancel")?.length ?? 0) + (winListeners.get("blur")?.length ?? 0)).toBe(3);
      h.unbind();
      expect((winListeners.get("pointerup")?.length ?? 0) + (winListeners.get("pointercancel")?.length ?? 0) + (winListeners.get("blur")?.length ?? 0)).toBe(0);
    } finally {
      (globalThis as any).window = origWindow;
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    }
  });

  test("R3-P1-1: detached child target while host el stays connected still delivers in-card pointermove/pointerup to tracker (M1), while off-card window pointerup cancels cleanly (R2-P1-2)", () => {
    const origWindow = (globalThis as any).window;
    const winListeners = new Map<string, Array<{ fn: Listener; capture: boolean }>>();
    const mockWin = {
      addEventListener(type: string, fn: Listener, capture = false) {
        const list = winListeners.get(type) ?? [];
        list.push({ fn, capture: Boolean(capture) });
        winListeners.set(type, list);
      },
      removeEventListener(type: string, fn: Listener, capture = false) {
        const list = winListeners.get(type);
        if (!list) return;
        const idx = list.findIndex((item) => item.fn === fn && item.capture === Boolean(capture));
        if (idx >= 0) list.splice(idx, 1);
      },
    };
    const emitWin = (type: string, ev: any = {}) => {
      for (const { fn } of [...(winListeners.get(type) ?? [])]) fn(ev);
    };
    (globalThis as any).window = mockWin;

    try {
      const h = makeCardHarness({ edges: ALL, scrollHeight: 1162, clientHeight: 580, scrollTop: 0 });
      const oldTitle = h.makeTarget({ inScroller: true, id: "old-title" });
      const oldOpt = h.makeTarget({ inScroller: true, id: "old-opt" });
      const newChild = h.makeTarget({ inScroller: true, id: "new-child" });
      const outside = h.makeTarget({ inScroller: false, inCard: false, id: "outside" });

      // 1. Mouse M1 swipe: press on oldTitle -> child detaches -> move & up reach tracker (commit -> main.ts M1 guard)
      h.emit("pointerdown", 180, 300, 0, "mouse", 1, { target: oldTitle });
      oldTitle.isConnected = false;
      h.emit("pointermove", 240, 300, 20, "mouse", 1, { target: h.cardEl });
      h.emit("pointermove", 340, 300, 40, "mouse", 1, { target: h.cardEl });
      emitWin("pointerup", { pointerId: 1, pointerType: "mouse", button: 0, clientX: 340, clientY: 300, timeStamp: 50, target: h.cardEl });
      h.emit("pointerup", 340, 300, 50, "mouse", 1, { target: h.cardEl });
      expect(h.events.some((x) => x.ev.kind === "drag")).toBe(true);
      expect(h.events.at(-1)?.ev).toMatchObject({ kind: "commit", dir: "right" });
      expect(h.getEndCount()).toBe(1);

      // 2. Touch M1 tap inside overflowing .card-scroll: oldOpt & scroller detach -> in-card release delivers single tap
      h.events.length = 0;
      h.emit("pointerdown", 200, 700, 100, "touch", 2, { target: oldOpt });
      oldOpt.isConnected = false;
      h.scroller.isConnected = false;
      emitWin("pointerup", { pointerId: 2, pointerType: "touch", button: 0, clientX: 200, clientY: 700, timeStamp: 130, target: newChild });
      h.emit("pointerup", 200, 700, 130, "touch", 2, { target: newChild });
      const taps = h.events.filter((x) => x.ev.kind === "tap");
      expect(taps).toHaveLength(1);
      expect(taps[0]?.downTarget).toBe(oldOpt);
      expect(h.getEndCount()).toBe(2);

      // 3. Touch M1 horizontal swipe inside overflowing .card-scroll after scroller detached -> flows into tracker
      h.scroller.isConnected = true;
      const oldBody = h.makeTarget({ inScroller: true, id: "old-body" });
      h.events.length = 0;
      h.emit("pointerdown", 160, 460, 200, "touch", 3, { target: oldBody });
      oldBody.isConnected = false;
      h.scroller.isConnected = false;
      h.emit("pointermove", 220, 462, 220, "touch", 3, { target: newChild });
      h.emit("pointermove", 320, 464, 240, "touch", 3, { target: h.cardEl });
      emitWin("pointerup", { pointerId: 3, pointerType: "touch", button: 0, clientX: 320, clientY: 464, timeStamp: 255, target: h.cardEl });
      h.emit("pointerup", 320, 464, 255, "touch", 3, { target: h.cardEl });
      expect(h.events.at(-1)?.ev).toMatchObject({ kind: "commit", dir: "right" });
      expect(h.getEndCount()).toBe(3);

      // 4. Off-card window pointerup after child detach STILL cancels cleanly without deadlock (R2-P1-2 preserved)
      h.scroller.isConnected = true;
      const detachedOpt = h.makeTarget({ inScroller: true, id: "detached-opt" });
      h.events.length = 0;
      h.emit("pointerdown", 200, 700, 300, "touch", 4, { target: detachedOpt });
      detachedOpt.isConnected = false;
      h.scroller.isConnected = false;
      emitWin("pointerup", { pointerId: 4, pointerType: "touch", button: 0, clientX: 15, clientY: 15, timeStamp: 340, target: outside });
      expect(h.events.some((x) => x.ev.kind === "commit" || x.ev.kind === "tap")).toBe(false);
      expect(h.getEndCount()).toBe(4);

      // Subsequent tap after off-card release works cleanly (no deadlock)
      h.scroller.isConnected = true;
      h.events.length = 0;
      h.emit("pointerdown", 200, 700, 400, "touch", 5, { target: newChild });
      h.emit("pointerup", 200, 700, 425, "touch", 5, { target: newChild });
      expect(h.events.at(-1)?.ev).toEqual({ kind: "tap" });
      expect(h.getEndCount()).toBe(5);

      // 5. Host el itself disconnected cancels pointer cleanly on move
      h.events.length = 0;
      h.emit("pointerdown", 200, 700, 500, "touch", 6, { target: newChild });
      h.cardEl.isConnected = false;
      h.emit("pointermove", 260, 700, 520, "touch", 6, { target: newChild });
      expect(h.events.some((x) => x.ev.kind === "drag" || x.ev.kind === "commit")).toBe(false);
      expect(h.getEndCount()).toBe(6);

      h.unbind();
    } finally {
      (globalThis as any).window = origWindow;
    }
  });

  test("horizontal card swipe still commits even when .card-scroll has clipped scrollWidth > clientWidth", () => {
    const h = makeCardHarness({ edges: ALL, scrollHeight: 820, clientHeight: 580, scrollTop: 120 });
    // Simulate a clipped wide child inside vertical-only overflow-x:hidden .card-scroll
    h.scroller.scrollWidth = 440;
    h.scroller.clientWidth = 380;
    h.drag([
      [100, 420, 0],
      [140, 422, 16],
      [215, 424, 48],
    ]);
    expect(h.events.at(-1)?.ev).toMatchObject({ kind: "commit", dir: "right" });
    expect(h.scroller.scrollTop).toBe(120);
    h.unbind();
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
