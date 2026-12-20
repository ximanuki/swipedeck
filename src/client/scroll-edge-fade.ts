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

interface WatchedFrameEntry {
  ref: WeakRef<HTMLElement>;
  connected: boolean;
}

const disconnectByFrame = new WeakMap<HTMLElement, () => void>();
const activeFrames = new Set<WatchedFrameEntry>();
let domObserver: MutationObserver | null = null;

function stopDomObserver(): void {
  domObserver?.disconnect();
  domObserver = null;
}

function isInsideRemovedNodes(el: Node, removed: ReadonlySet<Node>): boolean {
  for (let cur: Node | null = el; cur; cur = cur.parentNode) {
    if (removed.has(cur)) return true;
  }
  return false;
}

/**
 * Sweeps active WeakRef entries and disconnects any watched frame that has left the document,
 * including hidden 0x0 frames inside closed <details> or display:none sheets whose
 * ResizeObserver never fires on detachment. Holds zero strong references to DOM nodes.
 */
export function sweepDetachedEdgeFades(removedNodes?: ReadonlySet<Node>): void {
  for (const entry of Array.from(activeFrames)) {
    const el = entry.ref.deref();
    if (!el) {
      activeFrames.delete(entry);
      continue;
    }
    if (el.isConnected) {
      entry.connected = true;
      continue;
    }
    if (!removedNodes || entry.connected || (removedNodes.size > 0 && isInsideRemovedNodes(el, removedNodes))) {
      activeFrames.delete(entry);
      disconnectByFrame.get(el)?.();
    }
  }
  if (activeFrames.size === 0) stopDomObserver();
}

function ensureDomObserver(): void {
  if (domObserver || activeFrames.size === 0) return;
  if (typeof MutationObserver !== "function" || typeof document === "undefined" || !document.documentElement) return;
  domObserver = new MutationObserver((mutations) => {
    let removed: Set<Node> | undefined;
    for (const m of mutations) {
      if (m.removedNodes.length > 0) {
        removed ??= new Set<Node>();
        for (const n of Array.from(m.removedNodes)) removed.add(n);
      }
    }
    if (removed) {
      sweepDetachedEdgeFades(removed);
      return;
    }
    for (const entry of Array.from(activeFrames)) {
      const el = entry.ref.deref();
      if (!el) activeFrames.delete(entry);
      else if (el.isConnected) entry.connected = true;
    }
    if (activeFrames.size === 0) stopDomObserver();
  });
  domObserver.observe(document.documentElement, { childList: true, subtree: true });
}

/**
 * Synchronously disconnects every horizontal edge-fade watcher mounted on `root` or its
 * descendants. Safe to call before `root.replaceChildren()` so hidden 0x0 watchers clean up
 * immediately without waiting for ResizeObserver or GC.
 */
export function disconnectHorizontalEdgeFades(root: ParentNode | null | undefined): void {
  if (!root) return;
  disconnectByFrame.get(root as HTMLElement)?.();
  if (typeof root.querySelectorAll === "function") {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-overflow]"))) {
      disconnectByFrame.get(el)?.();
    }
  }
}

/**
 * Computes the vertical offset (CSS px, relative to the frame's snapped padding-box top)
 * of a 1px collapsed horizontal table border (`border-collapse: collapse`).
 * CSS Tables centers a 1px collapsed border on the row boundary grid line (`rowTop`), so its
 * top edge sits at `rowTop - 0.5`. Independently rounding `rowTop - 0.5` and `padTop` matches
 * Blink's independent layout-box pixel snapping across `@1x`, `@2x`, `@2.625x`, and `@3x`.
 */
export function snapTableRuleY(rowTop: number, padTop: number): number {
  if (!Number.isFinite(rowTop) || !Number.isFinite(padTop)) return 0;
  return Math.max(0, Math.round(rowTop - 0.5) - Math.round(padTop));
}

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

const PURE_TRANSLATE_MATRIX_RE = /^matrix\(\s*1\s*,\s*0\s*,\s*0\s*,\s*1\s*,/;

function hasVerticalScaleTransform(frame: HTMLElement): boolean {
  if (typeof getComputedStyle !== "function") return true;
  for (let el: HTMLElement | null = frame; el; el = el.parentElement) {
    const cs = getComputedStyle(el);
    const scale = cs.scale;
    if (scale && scale !== "none" && scale !== "1" && scale !== "1 1" && scale !== "1 1 1") {
      return true;
    }
    const tf = cs.transform;
    if (tf && tf !== "none" && !PURE_TRANSLATE_MATRIX_RE.test(tf)) {
      return true;
    }
  }
  return false;
}

export function measureTableChrome(
  frame: HTMLElement,
  content: HTMLElement,
): { headHeight: number; rules: TableRuleGeometry } {
  const frameRect = frame.getBoundingClientRect?.();
  if (!frameRect || frameRect.height <= 0) {
    return { headHeight: 0, rules: { headRuleY: null, bodyRuleYs: [] } };
  }
  const clientTop = frame.clientTop || 0;
  const rawOffsetHeight = frame.offsetHeight;
  const scaleY =
    Number.isFinite(rawOffsetHeight) && rawOffsetHeight > 0 && frameRect.height > 0 && hasVerticalScaleTransform(frame)
      ? frameRect.height / rawOffsetHeight
      : 1;
  const scaled = Math.abs(scaleY - 1) > 1e-4;
  const padTop = scaled ? clientTop : frameRect.top + clientTop;
  const toRuleY = (rectTop: number) =>
    snapTableRuleY(scaled ? (rectTop - frameRect.top) / scaleY : rectTop, padTop);

  const head = content.querySelector("thead") as HTMLElement | null;
  const headRect = head?.getBoundingClientRect?.();
  const rawHeadHeight = headRect && headRect.height > 0 ? headRect.height : 0;
  const headBottom =
    headRect && rawHeadHeight > 0
      ? Number.isFinite(headRect.bottom)
        ? headRect.bottom
        : headRect.top + rawHeadHeight
      : 0;

  const bodyRows = Array.from(content.querySelectorAll<HTMLElement>("tbody > tr"));
  let headRuleY: number | null = null;
  const bodyRuleYs: number[] = [];

  if (bodyRows.length > 0) {
    if (rawHeadHeight > 0) {
      const firstRect = bodyRows[0]!.getBoundingClientRect?.();
      headRuleY = firstRect && firstRect.height > 0 ? toRuleY(firstRect.top) : toRuleY(headBottom);
    }
    for (let i = 1; i < bodyRows.length; i++) {
      const rowRect = bodyRows[i]!.getBoundingClientRect?.();
      if (rowRect && rowRect.height > 0) {
        bodyRuleYs.push(toRuleY(rowRect.top));
      }
    }
  } else if (rawHeadHeight > 0) {
    headRuleY = toRuleY(headBottom);
  }

  const headBottomCoord = scaled ? (headBottom - frameRect.top) / scaleY : headBottom;
  const headHeight =
    rawHeadHeight > 0
      ? headRuleY !== null && headRuleY > 0
        ? headRuleY
        : Math.max(0, Math.round(headBottomCoord) - Math.round(padTop))
      : 0;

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
  disconnectByFrame.get(frame)?.();
  frame.dataset.overflow = "none";

  let endSlack = 0;
  let lastRules = "";
  let cachedGeom: TableRuleGeometry = { headRuleY: null, bodyRuleYs: [] };
  let observer: ResizeObserver | null = null;
  let shown = Boolean(frame.isConnected);
  let queued = false;
  let disconnected = false;
  let refitRaf: number | null = null;
  let toggleRaf: number | null = null;
  let animResyncRaf: number | null = null;
  const trackedAnims = new WeakSet<Animation>();
  const animListenerTargets = new Set<HTMLElement>();
  const entry: WatchedFrameEntry | null =
    typeof WeakRef === "function" ? { ref: new WeakRef(frame), connected: Boolean(frame.isConnected) } : null;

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

  const onAnimSettled = () => {
    if (disconnected || !frame.isConnected) return;
    if (animResyncRaf !== null) return;
    if (typeof requestAnimationFrame === "function") {
      animResyncRaf = requestAnimationFrame(() => {
        animResyncRaf = null;
        if (disconnected || !frame.isConnected) return;
        sync();
      });
    } else {
      sync();
    }
  };

  const onAnimEvent = (ev: Event) => {
    if (disconnected || !frame.isConnected) return;
    if (ev.target && !animListenerTargets.has(ev.target as HTMLElement)) return;
    if (ev.currentTarget && ev.target !== ev.currentTarget) return;
    onAnimSettled();
  };

  const watchAncestorAnimations = () => {
    if (!isTable || disconnected || !frame.isConnected) return;
    const body = typeof document !== "undefined" ? document.body : null;
    for (let el: HTMLElement | null = frame; el; el = el.parentElement) {
      if (!animListenerTargets.has(el)) {
        animListenerTargets.add(el);
        el.addEventListener("animationend", onAnimEvent, { passive: true });
        el.addEventListener("animationcancel", onAnimEvent, { passive: true });
      }
      const anims = typeof el.getAnimations === "function" ? el.getAnimations() : null;
      if (anims) {
        for (const anim of anims) {
          const state = anim.playState as string;
          if (state !== "running" && state !== "pending" && !anim.pending) continue;
          if (trackedAnims.has(anim)) continue;
          trackedAnims.add(anim);
          if (anim.finished && typeof anim.finished.then === "function") {
            void anim.finished.then(onAnimSettled, onAnimSettled);
          }
        }
      }
      if (body && el === body) break;
    }
  };

  const sync = () => {
    if (disconnected) return;
    measurePadding();
    refreshChrome();
    updateState();
    watchAncestorAnimations();
  };

  const onScroll = () => {
    if (disconnected) return;
    updateState();
  };

  const onToggle = () => {
    if (disconnected) return;
    sync();
    if (typeof requestAnimationFrame === "function") {
      if (toggleRaf !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(toggleRaf);
      }
      toggleRaf = requestAnimationFrame(() => {
        toggleRaf = null;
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
    if (typeof cancelAnimationFrame === "function") {
      if (refitRaf !== null) cancelAnimationFrame(refitRaf);
      if (toggleRaf !== null) cancelAnimationFrame(toggleRaf);
      if (animResyncRaf !== null) cancelAnimationFrame(animResyncRaf);
    }
    refitRaf = null;
    toggleRaf = null;
    animResyncRaf = null;
    queued = false;
    scroller.removeEventListener("scroll", onScroll);
    detailsTarget?.removeEventListener("toggle", onToggle);
    for (const el of animListenerTargets) {
      el.removeEventListener("animationend", onAnimEvent);
      el.removeEventListener("animationcancel", onAnimEvent);
    }
    animListenerTargets.clear();
    observer?.disconnect();
    observer = null;
    if (disconnectByFrame.get(frame) === disconnect) disconnectByFrame.delete(frame);
    if (entry) {
      activeFrames.delete(entry);
      if (activeFrames.size === 0) stopDomObserver();
    }
  };

  disconnectByFrame.set(frame, disconnect);
  if (entry) {
    activeFrames.add(entry);
    ensureDomObserver();
  }
  watchAncestorAnimations();

  if (typeof ResizeObserver === "function") {
    const refit = () => {
      refitRaf = null;
      queued = false;
      if (disconnected || !frame.isConnected) return;
      fitTable();
      refreshChrome();
      updateState();
      watchAncestorAnimations();
    };
    observer = new ResizeObserver(() => {
      if (disconnected) return;
      if (frame.isConnected) {
        shown = true;
        if (entry) entry.connected = true;
      } else if (shown || entry?.connected) {
        disconnect();
        return;
      }
      sync();
      if (isTable && !queued && typeof requestAnimationFrame === "function") {
        queued = true;
        refitRaf = requestAnimationFrame(refit);
      }
    });
    observer.observe(scroller);
    observer.observe(content);
  }

  return { sync, disconnect };
}
