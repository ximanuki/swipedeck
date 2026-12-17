// Dynamic horizontal scroll edge-fade state and table-chrome synchronization.
// Keeps outer frame borders, rounded corners, language bars, and table header/row rules intact
// while softly fading overflowing inner content on the side(s) with remaining scroll travel.

export type EdgeFadeState = "none" | "end" | "start" | "both";

export interface EdgeFadeMetrics {
  scrollWidth: number;
  clientWidth: number;
  scrollLeft: number;
  /** Trailing blank padding width to ignore when deciding if content overflows. Defaults to 0. */
  endSlack?: number;
  /** Subpixel tolerance in CSS pixels. Defaults to 2. */
  tolerance?: number;
}

export interface TableRuleGeometry {
  /** Y offset (px, relative to frame padding-box top) of the header-bottom rule, if any. */
  headRuleY: number | null;
  /** Y offsets (px, relative to frame padding-box top) of subsequent body row dividers. */
  bodyRuleYs: readonly number[];
}

export interface HorizontalEdgeFadeOptions {
  /** Ignore scroller's trailing inline-end padding when testing whether code overflows. */
  ignoreEndPadding?: boolean;
  /** Table mode: sync --md-head tint band, unmasked horizontal row rules, and data-wide fit. */
  table?: boolean;
}

export interface HorizontalEdgeFadeHandle {
  sync(): void;
  disconnect(): void;
}

export const EDGE_FADE_TOLERANCE_PX = 2;

/**
 * Classifies horizontal scroll edge-fade visibility from scroller metrics:
 * - "none"  : no overflow beyond subpixel tolerance / trailing blank padding
 * - "end"   : at start edge; more content exists on the end (right) side
 * - "start" : at end edge; more content exists on the start (left) side
 * - "both"  : scrolled between edges; hidden content exists on both sides
 */
export function computeHorizontalEdgeFade(metrics: EdgeFadeMetrics): EdgeFadeState {
  const { scrollWidth, clientWidth, scrollLeft } = metrics;
  if (!Number.isFinite(scrollWidth) || !Number.isFinite(clientWidth) || clientWidth <= 0) {
    return "none";
  }
  const tol = Math.max(0, Number.isFinite(metrics.tolerance) ? metrics.tolerance! : EDGE_FADE_TOLERANCE_PX);
  const slack = Math.max(tol, Number.isFinite(metrics.endSlack) ? metrics.endSlack! : 0);
  const maxScroll = scrollWidth - clientWidth;
  if (maxScroll <= slack) return "none";

  const at = Math.abs(Number.isFinite(scrollLeft) ? scrollLeft : 0);
  const hasStart = at > tol;
  const hasEnd = at + clientWidth < scrollWidth - tol;
  if (hasStart && hasEnd) return "both";
  if (hasEnd) return "end";
  if (hasStart) return "start";
  return "none";
}

/**
 * Builds CSS background layers painted on `.md-table-frame` (behind the masked `.md-scroll`)
 * so horizontal table divider lines stay visually continuous across the edge-fade zones.
 */
export function buildTableRuleLayers(state: EdgeFadeState, geom: TableRuleGeometry): string {
  if (state === "none") return "";
  const rules: Array<{ y: number; color: string }> = [];
  if (geom.headRuleY !== null && Number.isFinite(geom.headRuleY) && geom.headRuleY >= 0) {
    rules.push({ y: geom.headRuleY, color: "var(--md-rule-head-bg)" });
  }
  for (const y of geom.bodyRuleYs) {
    if (Number.isFinite(y) && y >= 0) {
      rules.push({ y, color: "var(--md-rule-body-bg)" });
    }
  }
  if (!rules.length) return "";

  const layers: string[] = [];
  const addEdge = (dir: "to left" | "to right", posX: "right 0px" | "left 0px") => {
    for (const { y, color } of rules) {
      layers.push(
        `linear-gradient(${dir}, ` +
          `color-mix(in srgb, ${color} var(--md-rule-comp-end), transparent) 0, ` +
          `color-mix(in srgb, ${color} var(--md-rule-comp-mid), transparent) calc(var(--edge-fade-w) * 0.44), ` +
          `color-mix(in srgb, ${color} var(--md-rule-comp-inner), transparent) calc(var(--edge-fade-w) - 1px), ` +
          `transparent var(--edge-fade-w)) ${posX} top ${y}px / var(--edge-fade-w) 1px no-repeat`,
      );
    }
  };
  if (state === "end" || state === "both") addEdge("to left", "right 0px");
  if (state === "start" || state === "both") addEdge("to right", "left 0px");
  return layers.join(", ");
}

function measureTableChrome(
  frame: HTMLElement,
  content: HTMLElement,
): { headHeight: number; rules: TableRuleGeometry } {
  const frameRect = frame.getBoundingClientRect?.();
  if (!frameRect || frameRect.height <= 0) {
    return { headHeight: 0, rules: { headRuleY: null, bodyRuleYs: [] } };
  }
  const padTop = frameRect.top + (frame.clientTop || 0);
  const head = content.querySelector("thead") as HTMLElement | null;
  const headRect = head?.getBoundingClientRect?.();
  const headHeight = headRect && headRect.height > 0 ? headRect.height : 0;

  const bodyRows = Array.from(content.querySelectorAll<HTMLElement>("tbody > tr"));
  let headRuleY: number | null = null;
  const bodyRuleYs: number[] = [];

  if (bodyRows.length > 0) {
    const firstRect = bodyRows[0]!.getBoundingClientRect?.();
    if (firstRect && firstRect.height > 0) {
      headRuleY = Math.max(0, Math.round(firstRect.top - padTop));
    } else if (headHeight > 0) {
      headRuleY = Math.max(0, Math.round(headHeight - 1));
    }
    for (let i = 1; i < bodyRows.length; i++) {
      const rowRect = bodyRows[i]!.getBoundingClientRect?.();
      if (rowRect && rowRect.height > 0) {
        bodyRuleYs.push(Math.max(0, Math.round(rowRect.top - padTop)));
      }
    }
  } else if (headHeight > 0) {
    headRuleY = Math.max(0, Math.round(headHeight - 1));
  }

  return { headHeight, rules: { headRuleY, bodyRuleYs } };
}

/**
 * Watches `scroller` and its `content` inside `frame`, updating `frame.dataset.overflow`
 * ("none" | "end" | "start" | "both") on scroll, resize, font load, and <details> toggles.
 * Automatically disconnects its ResizeObserver once the frame is detached after being shown.
 */
export function watchHorizontalEdgeFade(
  frame: HTMLElement,
  scroller: HTMLElement,
  content: HTMLElement,
  opts: HorizontalEdgeFadeOptions = {},
): HorizontalEdgeFadeHandle {
  const isTable = opts.table === true || content.tagName === "TABLE";
  const ignoreEndPadding = opts.ignoreEndPadding === true;
  frame.dataset.overflow = "none";

  let endSlack = 0;
  let lastRules = "";
  let cachedGeom: TableRuleGeometry = { headRuleY: null, bodyRuleYs: [] };
  let observer: ResizeObserver | null = null;
  let shown = false;
  let queued = false;
  let disconnected = false;

  const measurePadding = () => {
    if (!ignoreEndPadding || typeof getComputedStyle !== "function") {
      endSlack = 0;
      return;
    }
    const pad = parseFloat(getComputedStyle(scroller).paddingInlineEnd);
    endSlack = Number.isFinite(pad) && pad > 0 ? pad : 0;
  };

  const applyTableRules = (state: EdgeFadeState) => {
    if (!isTable) return;
    const layers = buildTableRuleLayers(state, cachedGeom);
    if (layers === lastRules) return;
    lastRules = layers;
    if (layers) frame.style.setProperty("--md-row-rules", layers);
    else frame.style.removeProperty("--md-row-rules");
  };

  const refreshChrome = () => {
    if (!isTable) return;
    const { headHeight, rules } = measureTableChrome(frame, content);
    cachedGeom = rules;
    if (headHeight > 0) {
      frame.style.setProperty("--md-head", headHeight + "px");
      frame.dataset.head = "band";
    }
  };

  // A table that cannot fit even with its cells wrapped scrolls anyway: then (data-wide) each cell
  // keeps its text on one line up to 17em, so a short heading never breaks inside a word. Measured
  // in the wrapped layout, so a table that fits by wrapping keeps fitting. Only on size changes
  // (never on scroll): the wrapped layout is narrower, and reading it would clamp scrollLeft,
  // so the position is restored once the wide layout returns.
  const fitTable = () => {
    if (!isTable) return;
    const left = scroller.scrollLeft;
    const wide = frame.dataset.wide === "1";
    if (wide) delete frame.dataset.wide;
    if (scroller.scrollWidth - scroller.clientWidth > EDGE_FADE_TOLERANCE_PX) {
      frame.dataset.wide = "1";
      if (wide && scroller.scrollLeft !== left) scroller.scrollLeft = left;
    }
  };

  const updateState = () => {
    const state = computeHorizontalEdgeFade({
      scrollWidth: scroller.scrollWidth,
      clientWidth: scroller.clientWidth,
      scrollLeft: scroller.scrollLeft,
      endSlack,
      tolerance: EDGE_FADE_TOLERANCE_PX,
    });
    if (frame.dataset.overflow !== state) frame.dataset.overflow = state;
    applyTableRules(state);
  };

  const sync = () => {
    if (disconnected) return;
    measurePadding();
    refreshChrome();
    updateState();
  };

  const onScroll = () => {
    if (disconnected) return;
    updateState();
  };

  const onToggle = () => {
    if (disconnected) return;
    sync();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (!disconnected && frame.isConnected) sync();
      });
    }
  };

  const detailsTarget = frame.tagName === "DETAILS" ? frame : null;
  scroller.addEventListener("scroll", onScroll, { passive: true });
  detailsTarget?.addEventListener("toggle", onToggle);

  const disconnect = () => {
    if (disconnected) return;
    disconnected = true;
    scroller.removeEventListener("scroll", onScroll);
    detailsTarget?.removeEventListener("toggle", onToggle);
    observer?.disconnect();
    observer = null;
  };

  if (typeof ResizeObserver === "function") {
    const refit = () => {
      queued = false;
      if (disconnected || !frame.isConnected) return;
      fitTable();
      refreshChrome();
      updateState();
    };
    observer = new ResizeObserver(() => {
      if (disconnected) return;
      if (frame.isConnected) shown = true;
      else if (shown) {
        disconnect();
        return;
      }
      sync();
      if (isTable && !queued && typeof requestAnimationFrame === "function") {
        queued = true;
        requestAnimationFrame(refit);
      }
    });
    observer.observe(scroller);
    observer.observe(content);
  }

  return { sync, disconnect };
}
