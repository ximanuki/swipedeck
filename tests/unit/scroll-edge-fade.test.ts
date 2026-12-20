import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildTableRuleLayers,
  computeHorizontalEdgeFade,
  disconnectHorizontalEdgeFades,
  EDGE_FADE_TOLERANCE_PX,
  measureTableChrome,
  snapTableRuleY,
  sweepDetachedEdgeFades,
  watchHorizontalEdgeFade,
} from "../../src/client/scroll-edge-fade";
import { installMiniDom, MiniEvent, type InstalledDom, type MiniElement } from "./helpers/mini-dom";

const ROOT = resolve(import.meta.dir, "../..");

describe("computeHorizontalEdgeFade", () => {
  test("returns none when there is no overflow or within 2px subpixel tolerance", () => {
    expect(EDGE_FADE_TOLERANCE_PX).toBe(2);
    expect(computeHorizontalEdgeFade({ scrollWidth: 300, clientWidth: 300, scrollLeft: 0 })).toBe("none");
    expect(computeHorizontalEdgeFade({ scrollWidth: 280, clientWidth: 300, scrollLeft: 0 })).toBe("none");
    expect(computeHorizontalEdgeFade({ scrollWidth: 301, clientWidth: 300, scrollLeft: 0 })).toBe("none");
    expect(computeHorizontalEdgeFade({ scrollWidth: 302, clientWidth: 300, scrollLeft: 0 })).toBe("none");
    expect(computeHorizontalEdgeFade({ scrollWidth: 300, clientWidth: 0, scrollLeft: 0 })).toBe("none");
    expect(computeHorizontalEdgeFade({ scrollWidth: Number.NaN, clientWidth: 300, scrollLeft: 0 })).toBe("none");
  });

  test("returns end at left edge, both in the middle, and start at right edge (with 2px tolerance)", () => {
    // Overflow of 600px (scrollWidth 900, clientWidth 300)
    expect(computeHorizontalEdgeFade({ scrollWidth: 900, clientWidth: 300, scrollLeft: 0 })).toBe("end");
    expect(computeHorizontalEdgeFade({ scrollWidth: 900, clientWidth: 300, scrollLeft: 1 })).toBe("end");
    expect(computeHorizontalEdgeFade({ scrollWidth: 900, clientWidth: 300, scrollLeft: 2 })).toBe("end");

    expect(computeHorizontalEdgeFade({ scrollWidth: 900, clientWidth: 300, scrollLeft: 2.1 })).toBe("both");
    expect(computeHorizontalEdgeFade({ scrollWidth: 900, clientWidth: 300, scrollLeft: 3 })).toBe("both");
    expect(computeHorizontalEdgeFade({ scrollWidth: 900, clientWidth: 300, scrollLeft: 300 })).toBe("both");
    expect(computeHorizontalEdgeFade({ scrollWidth: 900, clientWidth: 300, scrollLeft: 597 })).toBe("both");
    expect(computeHorizontalEdgeFade({ scrollWidth: 900, clientWidth: 300, scrollLeft: 597.9 })).toBe("both");

    expect(computeHorizontalEdgeFade({ scrollWidth: 900, clientWidth: 300, scrollLeft: 598 })).toBe("start");
    expect(computeHorizontalEdgeFade({ scrollWidth: 900, clientWidth: 300, scrollLeft: 599 })).toBe("start");
    expect(computeHorizontalEdgeFade({ scrollWidth: 900, clientWidth: 300, scrollLeft: 600 })).toBe("start");
    expect(computeHorizontalEdgeFade({ scrollWidth: 900, clientWidth: 300, scrollLeft: 610 })).toBe("start");
  });

  test("handles tiny overflows just past the 2px boundary", () => {
    expect(computeHorizontalEdgeFade({ scrollWidth: 303, clientWidth: 300, scrollLeft: 0 })).toBe("end");
    expect(computeHorizontalEdgeFade({ scrollWidth: 303, clientWidth: 300, scrollLeft: 3 })).toBe("start");
    // When maxScroll is 4px and scrollLeft is exactly 2px, <=2px remains on both edges
    expect(computeHorizontalEdgeFade({ scrollWidth: 304, clientWidth: 300, scrollLeft: 2 })).toBe("none");
  });

  test("respects trailing blank padding slack (endSlack) for code blocks", () => {
    // Only 8px of overflow, all inside 10px trailing padding -> no fade
    expect(computeHorizontalEdgeFade({ scrollWidth: 308, clientWidth: 300, scrollLeft: 0, endSlack: 10 })).toBe("none");
    expect(computeHorizontalEdgeFade({ scrollWidth: 310, clientWidth: 300, scrollLeft: 0, endSlack: 10 })).toBe("none");
    // 11px of overflow exceeds 10px trailing padding -> real code overflows
    expect(computeHorizontalEdgeFade({ scrollWidth: 311, clientWidth: 300, scrollLeft: 0, endSlack: 10 })).toBe("end");
    expect(computeHorizontalEdgeFade({ scrollWidth: 311, clientWidth: 300, scrollLeft: 5, endSlack: 10 })).toBe("both");
    expect(computeHorizontalEdgeFade({ scrollWidth: 311, clientWidth: 300, scrollLeft: 10, endSlack: 10 })).toBe("start");
  });

  test("handles negative scrollLeft (RTL scrollers) and custom tolerance", () => {
    expect(computeHorizontalEdgeFade({ scrollWidth: 800, clientWidth: 300, scrollLeft: -200 })).toBe("both");
    expect(computeHorizontalEdgeFade({ scrollWidth: 800, clientWidth: 300, scrollLeft: -500 })).toBe("start");
    expect(computeHorizontalEdgeFade({ scrollWidth: 305, clientWidth: 300, scrollLeft: 0, tolerance: 5 })).toBe("none");
    expect(computeHorizontalEdgeFade({ scrollWidth: 306, clientWidth: 300, scrollLeft: 0, tolerance: 5 })).toBe("end");
  });
});

describe("buildTableRuleLayers", () => {
  test("returns empty string when state is none or geometry has no valid rules", () => {
    expect(buildTableRuleLayers("none", { headRuleY: 32, bodyRuleYs: [64, 96] })).toBe("");
    expect(buildTableRuleLayers("end", { headRuleY: null, bodyRuleYs: [] })).toBe("");
  });

  test("emits right-edge, left-edge, or both-edge compensating horizontal rule layers", () => {
    const geom = { headRuleY: 32, bodyRuleYs: [68, 104] };
    const endLayers = buildTableRuleLayers("end", geom);
    expect(endLayers).toContain("linear-gradient(to left");
    expect(endLayers).not.toContain("linear-gradient(to right");
    expect(endLayers).toContain("right 0px top 32px / var(--edge-fade-w) 1px no-repeat");
    expect(endLayers).toContain("right 0px top 68px / var(--edge-fade-w) 1px no-repeat");
    expect(endLayers).toContain("right 0px top 104px / var(--edge-fade-w) 1px no-repeat");
    expect(endLayers).toContain("var(--md-rule-head-bg)");
    expect(endLayers).toContain("var(--md-rule-body-bg)");

    const startLayers = buildTableRuleLayers("start", geom);
    expect(startLayers).toContain("linear-gradient(to right");
    expect(startLayers).not.toContain("linear-gradient(to left");
    expect(startLayers).toContain("left 0px top 32px / var(--edge-fade-w) 1px no-repeat");

    const bothLayers = buildTableRuleLayers("both", geom);
    expect(bothLayers).toContain("right 0px top 32px");
    expect(bothLayers).toContain("left 0px top 32px");
    expect(bothLayers).toContain("right 0px top 104px");
    expect(bothLayers).toContain("left 0px top 104px");
  });
});

describe("snapTableRuleY & measureTableChrome (collapsed border -0.5px independent snap)", () => {
  test("accounts for -0.5px collapsed border center offset and independent padTop rounding", () => {
    // R1 regression case 1: padTop rounds up (201.6 -> 202), rowTop-0.5 rounds down (311.163 -> 311)
    // Naive Math.round(311.663 - 201.6) = 110 (+1px error); actual rendered border is 109px.
    expect(snapTableRuleY(311.663, 201.6)).toBe(109);

    // R1 regression case 2: fractional difference in [0.5, 1.0)
    // padTop = 100.0, rowTop = 165.5625 -> borderTop = 165.0625 -> 165 - 100 = 65 (not 66)
    expect(snapTableRuleY(165.5625, 100.0)).toBe(65);
    expect(snapTableRuleY(284.6875, 100.0)).toBe(184);

    // Exact integer & .5 boundaries
    expect(snapTableRuleY(46.0, 21.5)).toBe(24);
    expect(snapTableRuleY(86.5, 21.5)).toBe(64);
    expect(snapTableRuleY(106.9844, 21.5)).toBe(84);
    expect(snapTableRuleY(127.4844, 21.5)).toBe(105);

    // Clamps negative / non-finite safely
    expect(snapTableRuleY(10, 20)).toBe(0);
    expect(snapTableRuleY(Number.NaN, 10)).toBe(0);
    expect(snapTableRuleY(50, Number.POSITIVE_INFINITY)).toBe(0);
  });

  test("measures header rule, body dividers, headHeight, and fallback branches consistently", () => {
    const dom = installMiniDom({ language: "ja-JP" });
    try {
      const makeRect = (top: number, height: number) => ({
        left: 0,
        top,
        right: 300,
        bottom: top + height,
        width: 300,
        height,
        x: 0,
        y: top,
      });

      const frame = document.createElement("div") as unknown as MiniElement & { clientTop: number };
      frame.clientTop = 1;
      frame.getBoundingClientRect = () => makeRect(200.6, 220);

      const table = document.createElement("table") as unknown as MiniElement;
      const thead = document.createElement("thead") as unknown as MiniElement;
      thead.getBoundingClientRect = () => makeRect(201.6, 33.9);
      const tbody = document.createElement("tbody") as unknown as MiniElement;

      const r0 = document.createElement("tr") as unknown as MiniElement;
      r0.getBoundingClientRect = () => makeRect(235.5, 76.163);
      const r1 = document.createElement("tr") as unknown as MiniElement;
      r1.getBoundingClientRect = () => makeRect(311.663, 60.5);
      const r2 = document.createElement("tr") as unknown as MiniElement;
      r2.getBoundingClientRect = () => makeRect(372.163, 48.0);

      tbody.append(r0, r1, r2);
      table.append(thead, tbody);

      const measured = measureTableChrome(frame as unknown as HTMLElement, table as unknown as HTMLElement);
      // padTop = 201.6 -> round = 202
      // r0: round(235.5 - 0.5) - 202 = 235 - 202 = 33
      // r1: round(311.663 - 0.5) - 202 = 311 - 202 = 109
      // r2: round(372.163 - 0.5) - 202 = 372 - 202 = 170
      expect(measured.rules.headRuleY).toBe(33);
      expect(measured.rules.bodyRuleYs).toEqual([109, 170]);
      expect(measured.headHeight).toBe(33);

      // Fallback when first body row has 0 height: uses thead bottom with the same -0.5px snap
      r0.getBoundingClientRect = () => makeRect(235.5, 0);
      const fallbackFirstZero = measureTableChrome(frame as unknown as HTMLElement, table as unknown as HTMLElement);
      expect(fallbackFirstZero.rules.headRuleY).toBe(33);
      expect(fallbackFirstZero.headHeight).toBe(33);

      // Fallback when tbody is empty: still snaps thead bottom consistently
      tbody.replaceChildren();
      const headOnly = measureTableChrome(frame as unknown as HTMLElement, table as unknown as HTMLElement);
      expect(headOnly.rules.headRuleY).toBe(33);
      expect(headOnly.rules.bodyRuleYs).toEqual([]);
      expect(headOnly.headHeight).toBe(33);
    } finally {
      dom.restore();
    }
  });

  test("corrects vertical scaleY distortion during sheet-arrival transform without distorting resting subpixel heights", () => {
    const dom = installMiniDom({ language: "ja-JP" });
    const origGetComputedStyle = (globalThis as Record<string, unknown>).getComputedStyle;
    try {
      const makeRect = (top: number, height: number) => ({
        left: 0,
        top,
        right: 380,
        bottom: top + height,
        width: 380,
        height,
        x: 0,
        y: top,
      });

      const sheet = document.createElement("section") as unknown as MiniElement;
      const frame = document.createElement("div") as unknown as MiniElement & {
        clientTop: number;
        offsetHeight: number;
      };
      frame.clientTop = 1;
      frame.offsetHeight = 190;
      const table = document.createElement("table") as unknown as MiniElement;
      const thead = document.createElement("thead") as unknown as MiniElement;
      const tbody = document.createElement("tbody") as unknown as MiniElement;
      const rows = [0, 1, 2, 3].map(() => document.createElement("tr") as unknown as MiniElement);
      tbody.append(...rows);
      table.append(thead, tbody);
      frame.appendChild(table);
      sheet.appendChild(frame);
      document.body.appendChild(sheet as unknown as Node);

      // Unscaled resting positions relative to frame top (clientTop = 1 -> ruleYs = [29, 94, 124, 155])
      const unscaledOffsets = [30.5, 95.5, 125.5, 156.5];
      const scale = 0.99;
      const animTop = 218.23; // simulated translateY(18.23px) + scale(0.99)
      frame.getBoundingClientRect = () => makeRect(animTop, 190 * scale);
      thead.getBoundingClientRect = () => makeRect(animTop + 1 * scale, 29.5 * scale);
      rows.forEach((tr, idx) => {
        tr.getBoundingClientRect = () => makeRect(animTop + unscaledOffsets[idx]! * scale, 30 * scale);
      });

      // 1. MiniDOM fallback (no getComputedStyle): scaleY = 0.99 divides vertical deltas accurately
      delete (globalThis as Record<string, unknown>).getComputedStyle;
      const duringScaleNoCS = measureTableChrome(frame as unknown as HTMLElement, table as unknown as HTMLElement);
      expect(duringScaleNoCS.rules.headRuleY).toBe(29);
      expect(duringScaleNoCS.rules.bodyRuleYs).toEqual([94, 124, 155]);
      expect(duringScaleNoCS.headHeight).toBe(29);

      // 2. With getComputedStyle reporting scale matrix on ancestor: scaleY correction activates
      let sheetTransform = "matrix(0.99, 0, 0, 0.99, 0, 18.23)";
      (globalThis as Record<string, unknown>).getComputedStyle = (el: unknown) => ({
        transform: el === sheet ? sheetTransform : "none",
        scale: "none",
      });
      const duringScaleWithCS = measureTableChrome(frame as unknown as HTMLElement, table as unknown as HTMLElement);
      expect(duringScaleWithCS.rules.headRuleY).toBe(29);
      expect(duringScaleWithCS.rules.bodyRuleYs).toEqual([94, 124, 155]);
      expect(duringScaleWithCS.headHeight).toBe(29);

      // 3. At rest (transform: none) with fractional frameRect.height vs integer offsetHeight:
      //    does NOT falsely divide by 184.4375 / 184 and preserves independent Blink layout-box snapping.
      sheetTransform = "none";
      frame.offsetHeight = 220;
      frame.getBoundingClientRect = () => makeRect(200.6, 220.4375);
      thead.getBoundingClientRect = () => makeRect(201.6, 33.9);
      rows[0]!.getBoundingClientRect = () => makeRect(235.5, 76.163);
      rows[1]!.getBoundingClientRect = () => makeRect(311.663, 60.5);
      rows[2]!.getBoundingClientRect = () => makeRect(372.163, 48.0);
      rows[3]!.getBoundingClientRect = () => makeRect(420.163, 0);
      const atRestSubpixel = measureTableChrome(frame as unknown as HTMLElement, table as unknown as HTMLElement);
      expect(atRestSubpixel.rules.headRuleY).toBe(33);
      expect(atRestSubpixel.rules.bodyRuleYs).toEqual([109, 170]);
      expect(atRestSubpixel.headHeight).toBe(33);

      // 4. Pure translateY matrix (reveal(body)) does NOT falsely trigger scaleY division
      sheetTransform = "matrix(1, 0, 0, 1, 0, 6)";
      const pureTranslate = measureTableChrome(frame as unknown as HTMLElement, table as unknown as HTMLElement);
      expect(pureTranslate.rules.headRuleY).toBe(33);
      expect(pureTranslate.rules.bodyRuleYs).toEqual([109, 170]);
    } finally {
      if (origGetComputedStyle === undefined) delete (globalThis as Record<string, unknown>).getComputedStyle;
      else (globalThis as Record<string, unknown>).getComputedStyle = origGetComputedStyle;
      dom.restore();
    }
  });
});

describe("watchHorizontalEdgeFade DOM lifecycle", () => {
  let dom: InstalledDom;
  let renderCodeBlock: typeof import("../../src/client/card-view").renderCodeBlock;
  let origResizeObserver: typeof ResizeObserver | undefined;

  beforeAll(async () => {
    dom = installMiniDom({ language: "ja-JP" });
    ({ renderCodeBlock } = await import("../../src/client/card-view"));
    origResizeObserver = globalThis.ResizeObserver;
  });

  afterAll(() => {
    if (origResizeObserver === undefined) delete (globalThis as Record<string, unknown>).ResizeObserver;
    else globalThis.ResizeObserver = origResizeObserver;
    dom.restore();
  });

  test("tracks scroll, details toggle, ResizeObserver, and auto-disconnects on detach", () => {
    const callbacks: Array<() => void> = [];
    let disconnected = 0;
    class FakeResizeObserver {
      private cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
        callbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {
        disconnected++;
      }
    }
    (globalThis as Record<string, unknown>).ResizeObserver = FakeResizeObserver;

    const details = renderCodeBlock({
      label: "wide.ts",
      lang: "ts",
      content: "export const veryLongIdentifier = " + "'x'".repeat(120) + ";",
    }) as unknown as MiniElement;
    const pre = details.querySelector(".code-pre")!;
    document.body.appendChild(details as unknown as Node);

    expect(details.dataset.overflow).toBe("none");

    // Simulate layout opening to wide overflow
    pre.clientWidth = 300;
    pre.scrollWidth = 900;
    pre.scrollLeft = 0;
    callbacks[callbacks.length - 1]!();
    expect(details.dataset.overflow).toBe("end");

    // Scroll to middle -> both
    pre.scrollLeft = 200;
    pre.dispatchEvent(new MiniEvent("scroll"));
    expect(details.dataset.overflow).toBe("both");

    // Scroll within 2px of right edge -> start
    pre.scrollLeft = 598;
    pre.dispatchEvent(new MiniEvent("scroll"));
    expect(details.dataset.overflow).toBe("start");

    // Scroll back within 2px of left edge -> end
    pre.scrollLeft = 2;
    pre.dispatchEvent(new MiniEvent("scroll"));
    expect(details.dataset.overflow).toBe("end");

    // Shrink content to fit within 2px -> none via toggle event
    pre.scrollWidth = 302;
    pre.scrollLeft = 0;
    details.dispatchEvent(new MiniEvent("toggle"));
    expect(details.dataset.overflow).toBe("none");

    // Detach and trigger observer -> disconnects cleanly (no leak)
    document.body.removeChild(details as unknown as Node);
    callbacks[callbacks.length - 1]!();
    expect(disconnected).toBe(1);
  });

  test("explicit disconnect stops responding to scroll events", () => {
    const frame = document.createElement("div") as unknown as MiniElement;
    const scroller = document.createElement("div") as unknown as MiniElement;
    const content = document.createElement("div") as unknown as MiniElement;
    scroller.appendChild(content);
    frame.appendChild(scroller);

    const handle = watchHorizontalEdgeFade(
      frame as unknown as HTMLElement,
      scroller as unknown as HTMLElement,
      content as unknown as HTMLElement,
    );
    scroller.clientWidth = 240;
    scroller.scrollWidth = 600;
    scroller.scrollLeft = 0;
    handle.sync();
    expect(frame.dataset.overflow).toBe("end");

    handle.disconnect();
    scroller.scrollLeft = 200;
    scroller.dispatchEvent(new MiniEvent("scroll"));
    expect(frame.dataset.overflow).toBe("end");
  });

  test("disconnects hidden 0x0 watchers (closed <details> / display:none) deterministically on detach", () => {
    sweepDetachedEdgeFades();
    let created = 0;
    let disconnected = 0;
    class HiddenTrackingRO {
      constructor(_cb: () => void) {
        created++;
      }
      observe() {}
      unobserve() {}
      disconnect() {
        disconnected++;
      }
    }
    const origMutationObserver = (globalThis as Record<string, unknown>).MutationObserver;
    const mutationCbs: Array<(records: Array<{ removedNodes: Node[] }>) => void> = [];
    let domObsDisconnected = 0;
    class FakeMutationObserver {
      constructor(cb: (records: Array<{ removedNodes: Node[] }>) => void) {
        mutationCbs.push(cb);
      }
      observe() {}
      disconnect() {
        domObsDisconnected++;
      }
    }
    (globalThis as Record<string, unknown>).ResizeObserver = HiddenTrackingRO;
    (globalThis as Record<string, unknown>).MutationObserver = FakeMutationObserver;

    try {
      // 1. Container-level disconnectHorizontalEdgeFades before replaceChildren() (closed <details>, 0x0, RO never fired)
      const hostA = document.createElement("div") as unknown as MiniElement;
      document.body.appendChild(hostA as unknown as Node);
      for (let i = 0; i < 4; i++) {
        const closed = renderCodeBlock(
          { label: `closed-${i}.ts`, lang: "ts", content: "const x = " + "'a'".repeat(120) + ";" },
          i + 1,
          false,
        ) as unknown as MiniElement;
        hostA.appendChild(closed);
      }
      expect(created).toBe(4);
      expect(disconnected).toBe(0);
      disconnectHorizontalEdgeFades(hostA as unknown as ParentNode);
      hostA.replaceChildren();
      expect(disconnected).toBe(4);

      // 2. Raw replaceChildren() WITHOUT explicit container call: MutationObserver + WeakRef sweep disconnects all 0x0 frames
      const hostB = document.createElement("div") as unknown as MiniElement;
      document.body.appendChild(hostB as unknown as Node);
      const removedNodes: Node[] = [];
      for (let i = 0; i < 5; i++) {
        const closed = renderCodeBlock(
          { label: `hidden-${i}.ts`, lang: "ts", content: "const y = " + "'b'".repeat(120) + ";" },
          i + 1,
          false,
        ) as unknown as MiniElement;
        hostB.appendChild(closed);
        removedNodes.push(closed as unknown as Node);
      }
      // Simulate initial mount mutation so entries are marked connected (even though RO never fired)
      const activeMutationCb = mutationCbs[mutationCbs.length - 1];
      expect(activeMutationCb).toBeDefined();
      activeMutationCb?.([]);
      expect(created).toBe(9);
      expect(disconnected).toBe(4);

      // Detach all 5 hidden 0x0 <details> via raw replaceChildren()
      hostB.replaceChildren();
      activeMutationCb?.([{ removedNodes }]);
      expect(disconnected).toBe(9);
      expect(domObsDisconnected).toBeGreaterThanOrEqual(1);

      // Sweeping again is a safe no-op
      sweepDetachedEdgeFades();
      expect(disconnected).toBe(9);

      hostA.remove();
      hostB.remove();
    } finally {
      sweepDetachedEdgeFades();
      if (origMutationObserver === undefined) delete (globalThis as Record<string, unknown>).MutationObserver;
      else (globalThis as Record<string, unknown>).MutationObserver = origMutationObserver;
    }
  });

  test("re-measures table rules once ancestor WAAPI/CSS animations settle and cleans up safely on disconnect()", async () => {
    const origRO = (globalThis as Record<string, unknown>).ResizeObserver;
    const origRAF = (globalThis as Record<string, unknown>).requestAnimationFrame;
    const origCAF = (globalThis as Record<string, unknown>).cancelAnimationFrame;

    let nextRafId = 1;
    const pendingRafs = new Map<number, () => void>();
    const cancelledRafIds: number[] = [];
    (globalThis as Record<string, unknown>).ResizeObserver = undefined;
    (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    };
    (globalThis as Record<string, unknown>).cancelAnimationFrame = (id: number) => {
      cancelledRafIds.push(id);
      pendingRafs.delete(id);
    };

    const flushRafs = () => {
      const batch = Array.from(pendingRafs.entries());
      pendingRafs.clear();
      for (const [, cb] of batch) cb();
    };

    const makeRect = (top: number, height: number) => ({
      left: 0,
      top,
      right: 380,
      bottom: top + height,
      width: 380,
      height,
      x: 0,
      y: top,
    });

    const buildTableTree = () => {
      const sheet = document.createElement("section") as unknown as MiniElement & {
        getAnimations?: () => Array<{ playState: string; pending?: boolean; finished: Promise<unknown> }>;
      };
      const sibling = document.createElement("button") as unknown as MiniElement;
      const frame = document.createElement("div") as unknown as MiniElement & { clientTop: number };
      frame.clientTop = 1;
      const scroller = document.createElement("div") as unknown as MiniElement;
      scroller.clientWidth = 380;
      scroller.scrollWidth = 520;
      scroller.scrollLeft = 0;
      const table = document.createElement("table") as unknown as MiniElement;
      const thead = document.createElement("thead") as unknown as MiniElement;
      const tbody = document.createElement("tbody") as unknown as MiniElement;
      const r0 = document.createElement("tr") as unknown as MiniElement;
      const r1 = document.createElement("tr") as unknown as MiniElement;
      tbody.append(r0, r1);
      table.append(thead, tbody);
      scroller.appendChild(table);
      frame.appendChild(scroller);
      sheet.append(sibling, frame);
      document.body.appendChild(sheet as unknown as Node);

      let translateShift = 0.45;
      const setShift = (shift: number) => {
        translateShift = shift;
      };
      // Rest (shift = 0): padTop = 200.0 (round 200), r1 - 0.5 = 354.1 (round 354) -> rule at 154px.
      // Animated (shift = +0.45): padTop = 200.45 (round 200), r1 - 0.5 = 354.55 (round 355) -> rule at 155px.
      frame.getBoundingClientRect = () => makeRect(199.0 + translateShift, 190);
      thead.getBoundingClientRect = () => makeRect(200.0 + translateShift, 29.6);
      r0.getBoundingClientRect = () => makeRect(229.6 + translateShift, 125.0);
      r1.getBoundingClientRect = () => makeRect(354.6 + translateShift, 35.0);

      return { sheet, sibling, frame, scroller, table, setShift };
    };

    try {
      // Case 1: WAAPI/CSS animation via ancestor getAnimations() -> anim.finished triggers 1 rAF resync
      const t1 = buildTableTree();
      let resolveAnim!: () => void;
      const finished = new Promise<void>((r) => {
        resolveAnim = r;
      });
      const fakeAnim = { playState: "running", pending: false, finished };
      t1.sheet.getAnimations = () => [fakeAnim];
      t1.setShift(0.45);

      const h1 = watchHorizontalEdgeFade(
        t1.frame as unknown as HTMLElement,
        t1.scroller as unknown as HTMLElement,
        t1.table as unknown as HTMLElement,
      );
      h1.sync();
      expect(t1.frame.style.getPropertyValue("--md-row-rules")).toContain("top 155px");
      // Calling sync() again while same animation runs does not duplicate callbacks
      h1.sync();
      expect(pendingRafs.size).toBe(0);

      // Animation settles back to rest (shift = 0)
      t1.setShift(0);
      fakeAnim.playState = "finished";
      resolveAnim();
      await Promise.resolve();
      await Promise.resolve();
      expect(pendingRafs.size).toBe(1);
      flushRafs();
      expect(t1.frame.style.getPropertyValue("--md-row-rules")).toContain("top 154px");
      expect(t1.frame.style.getPropertyValue("--md-row-rules")).not.toContain("top 155px");
      h1.disconnect();
      t1.sheet.remove();

      // Case 2: Fallback animationend / animationcancel without getAnimations (MiniDOM) & sibling ignored
      const t2 = buildTableTree();
      t2.setShift(0.45);
      const h2 = watchHorizontalEdgeFade(
        t2.frame as unknown as HTMLElement,
        t2.scroller as unknown as HTMLElement,
        t2.table as unknown as HTMLElement,
      );
      h2.sync();
      expect(t2.frame.style.getPropertyValue("--md-row-rules")).toContain("top 155px");

      // Unrelated sibling bubbling animationend must be ignored
      t2.setShift(0);
      t2.sibling.dispatchEvent(new MiniEvent("animationend", { bubbles: true }));
      expect(pendingRafs.size).toBe(0);

      // Ancestor animationend schedules 1 rAF and re-snaps to rest
      t2.sheet.dispatchEvent(new MiniEvent("animationend", { bubbles: true }));
      expect(pendingRafs.size).toBe(1);
      flushRafs();
      expect(t2.frame.style.getPropertyValue("--md-row-rules")).toContain("top 154px");

      // Ancestor animationcancel also resyncs
      t2.setShift(0.45);
      t2.sheet.dispatchEvent(new MiniEvent("animationcancel", { bubbles: true }));
      expect(pendingRafs.size).toBe(1);
      flushRafs();
      expect(t2.frame.style.getPropertyValue("--md-row-rules")).toContain("top 155px");
      h2.disconnect();
      t2.sheet.remove();

      // Case 3: disconnect() cancels pending rAF, removes ancestor listeners, and ignores late finished rejection/resolution
      const t3 = buildTableTree();
      let rejectAnim!: (err: Error) => void;
      const abortedFinished = new Promise<void>((_, rej) => {
        rejectAnim = rej;
      });
      const pendingAnim = { playState: "pending", pending: true, finished: abortedFinished };
      t3.sheet.getAnimations = () => [pendingAnim];
      t3.setShift(0.45);

      const h3 = watchHorizontalEdgeFade(
        t3.frame as unknown as HTMLElement,
        t3.scroller as unknown as HTMLElement,
        t3.table as unknown as HTMLElement,
      );
      h3.sync();
      expect(t3.frame.style.getPropertyValue("--md-row-rules")).toContain("top 155px");

      // Trigger an animationend to enqueue a pending rAF, then disconnect() before rAF fires
      t3.setShift(0);
      t3.sheet.dispatchEvent(new MiniEvent("animationend", { bubbles: true }));
      expect(pendingRafs.size).toBe(1);
      const queuedId = Array.from(pendingRafs.keys())[0]!;
      h3.disconnect();
      expect(cancelledRafIds).toContain(queuedId);
      expect(pendingRafs.size).toBe(0);

      // Late animationend & rejected anim.finished after disconnect() must be no-ops
      t3.sheet.dispatchEvent(new MiniEvent("animationend", { bubbles: true }));
      rejectAnim(new Error("AbortError"));
      await Promise.resolve();
      await Promise.resolve();
      expect(pendingRafs.size).toBe(0);
      expect(t3.frame.style.getPropertyValue("--md-row-rules")).toContain("top 155px");
      t3.sheet.remove();
    } finally {
      (globalThis as Record<string, unknown>).ResizeObserver = origRO;
      (globalThis as Record<string, unknown>).requestAnimationFrame = origRAF;
      (globalThis as Record<string, unknown>).cancelAnimationFrame = origCAF;
    }
  });
});

describe("scrollbar & edge-fade stylesheet invariants", () => {
  test("no src/client/styles/*.css leaves scrollbar-width: thin/auto or visible webkit scrollbars", () => {
    const stylesDir = resolve(ROOT, "src/client/styles");
    const cssFiles = readdirSync(stylesDir).filter((f) => f.endsWith(".css")).sort();
    expect(cssFiles.length).toBeGreaterThan(0);

    for (const file of cssFiles) {
      const text = readFileSync(resolve(stylesDir, file), "utf8");
      expect(text).not.toMatch(/scrollbar-width\s*:\s*(thin|auto)\b/);
      expect(text).not.toMatch(/::-webkit-scrollbar[^{]*\{[^}]*display\s*:\s*block/);
      expect(text).not.toMatch(/::-webkit-scrollbar[^{]*\{[^}]*(?:width|height)\s*:\s*[1-9]\d*px/);
    }
  });

  test("built public/styles.css contains global scrollbar suppression and calibrated edge-fade curves", () => {
    const css = readFileSync(resolve(ROOT, "public/styles.css"), "utf8");
    expect(css).toContain("scrollbar-width: none;");
    expect(css).toContain("*::-webkit-scrollbar");
    expect(css).toContain("--md-table-fade-w: 42px;");
    expect(css).toContain("--md-table-fade-end: 0.40;");
    expect(css).toContain("--md-table-fade-end: 0.30;");
    expect(css).toContain("--md-code-fade-w: 36px;");
    expect(css).toContain("--md-code-fade-end: 0.46;");
    expect(css).toContain("--md-code-fade-end: 0.36;");
    expect(css).toContain('.card-code-block[data-overflow="end"] > .code-pre');
    expect(css).toContain('.card-code-block[data-overflow="both"] > .code-pre');
    expect(css).toContain('.card-code-block[data-overflow="start"] > .code-pre');
  });
});
