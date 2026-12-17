import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildTableRuleLayers,
  computeHorizontalEdgeFade,
  EDGE_FADE_TOLERANCE_PX,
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
