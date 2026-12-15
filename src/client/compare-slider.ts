// Before/After image comparison slider shared by the card media surface and fullscreen lightbox.
// Pure math + active compare-drag guard (checked by pointer.ts / gestures.ts to prevent card swipes)
// plus strict DOM-only (textContent / createElementNS) slider and 3+ image pair selector builders.

import type { MediaAsset } from "../shared/types";
import { t } from "./i18n";

const SVG_NS = "http://www.w3.org/2000/svg";

export interface ComparableImage {
  asset: MediaAsset;
  mediaIndex: number;
}

/** Visual attachments that can be overlaid in the Before/After comparison slider. */
export function isComparableImage(asset: MediaAsset): boolean {
  return asset.kind === "image" || asset.kind === "svg" || asset.kind === "animated-svg";
}

export function comparableImages(media: readonly MediaAsset[]): ComparableImage[] {
  const out: ComparableImage[] = [];
  media.forEach((asset, mediaIndex) => {
    if (isComparableImage(asset)) out.push({ asset, mediaIndex });
  });
  return out;
}

/** Clamps a comparison slider split percentage into [0, 100] (defaults non-finite to 50). */
export function clampComparePct(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

/** Converts a pointer clientX coordinate inside a slider rect into a clamped [0, 100] percentage. */
export function percentFromClientX(clientX: number, rectLeft: number, rectWidth: number): number {
  if (!Number.isFinite(clientX) || !Number.isFinite(rectLeft) || !Number.isFinite(rectWidth) || rectWidth <= 0) return 50;
  return clampComparePct(((clientX - rectLeft) / rectWidth) * 100);
}

/** Resolves a valid pair of distinct indices `[beforeIdx, afterIdx]` within `[0, count - 1]`. */
export function resolveComparePair(count: number, beforeIdx?: number, afterIdx?: number): [number, number] {
  if (count < 2) return [0, 0];
  const clampIdx = (n: number | undefined, fallback: number) =>
    typeof n === "number" && Number.isInteger(n) && n >= 0 && n < count ? n : fallback;
  const a = clampIdx(beforeIdx, 0);
  let b = clampIdx(afterIdx, a === 0 ? 1 : 0);
  if (b === a) b = (a + 1) % count;
  return [a, b];
}

// ---------------------------------------------------------------------------
// Active compare-drag guard (arbitrated with pointer.ts / gestures.ts)
// ---------------------------------------------------------------------------
const activeComparePointers = new Set<number>();

export function beginCompareDrag(pointerId: number): void {
  activeComparePointers.add(pointerId);
}

export function endCompareDrag(pointerId: number): void {
  activeComparePointers.delete(pointerId);
}

export function resetCompareDrag(): void {
  activeComparePointers.clear();
}

export function isCompareDragging(): boolean {
  return activeComparePointers.size > 0;
}

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------
function handleChevronSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const pts of ["9 17 4 12 9 7", "15 7 20 12 15 17"]) {
    const poly = document.createElementNS(SVG_NS, "polyline");
    poly.setAttribute("points", pts);
    svg.appendChild(poly);
  }
  return svg;
}

function expandIconSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ["M15 3h6v6", "M9 21H3v-6", "M21 3l-7 7", "M3 21l7-7"]) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

function shortAssetLabel(asset: MediaAsset, fallback: string): string {
  const clean = (asset.name ?? "").trim();
  if (!clean) return fallback;
  return clean.length > 22 ? `${clean.slice(0, 21)}…` : clean;
}

export interface CompareSliderOptions {
  before: MediaAsset;
  after: MediaAsset;
  initialPct?: number;
  variant: "card" | "fullscreen";
  renderAsset: (asset: MediaAsset) => Element;
  onPctChange?: (pct: number) => void;
  /** True when the surrounding fullscreen viewer HUD is currently hidden. */
  isHudHidden?: () => boolean;
  /** Called on a pure tap (no drag, not on the handle) on the compare image surface. */
  onTapSurface?: () => void;
  showExpand?: boolean;
}

export interface CompareSliderInstance {
  root: HTMLElement;
  setPct(pct: number): void;
  getPct(): number;
}

/**
 * Builds an interactive Before/After comparison slider with pointer drag + keyboard ArrowLeft/Right
 * and strict event isolation so horizontal drags never leak into card swipes.
 */
export function createCompareSlider(opts: CompareSliderOptions): CompareSliderInstance {
  const prefix = opts.variant === "fullscreen" ? "fs-" : "";
  let pct = clampComparePct(opts.initialPct ?? 50);

  const root = document.createElement("div");
  root.className = `cmp-slider cmp-${opts.variant}`;
  root.dataset.compareSurface = "1";
  root.dataset.pct = String(pct);
  root.setAttribute("data-testid", `${prefix}compare-slider`);

  const afterLayer = document.createElement("div");
  afterLayer.className = "cmp-layer cmp-after";
  afterLayer.setAttribute("data-testid", `${prefix}compare-after`);
  afterLayer.appendChild(opts.renderAsset(opts.after));

  const beforeLayer = document.createElement("div");
  beforeLayer.className = "cmp-layer cmp-before";
  beforeLayer.setAttribute("data-testid", `${prefix}compare-before`);
  beforeLayer.appendChild(opts.renderAsset(opts.before));

  const divider = document.createElement("div");
  divider.className = "cmp-divider";
  divider.setAttribute("aria-hidden", "true");

  const handle = document.createElement("div");
  handle.className = "cmp-handle";
  handle.setAttribute("role", "slider");
  handle.tabIndex = 0;
  handle.setAttribute("aria-label", t("media.compareSliderAria"));
  handle.setAttribute("aria-valuemin", "0");
  handle.setAttribute("aria-valuemax", "100");
  handle.setAttribute("aria-valuenow", String(Math.round(pct)));
  handle.setAttribute("data-testid", `${prefix}compare-handle`);
  handle.appendChild(handleChevronSvg());

  const pillBefore = document.createElement("span");
  pillBefore.className = "cmp-pill cmp-pill-before";
  pillBefore.setAttribute("data-testid", `${prefix}compare-pill-before`);
  const beforeName = shortAssetLabel(opts.before, t("media.compareBefore"));
  pillBefore.textContent = `${t("media.compareBefore")} · ${beforeName}`;
  pillBefore.title = opts.before.name;

  const pillAfter = document.createElement("span");
  pillAfter.className = "cmp-pill cmp-pill-after";
  pillAfter.setAttribute("data-testid", `${prefix}compare-pill-after`);
  const afterName = shortAssetLabel(opts.after, t("media.compareAfter"));
  pillAfter.textContent = `${t("media.compareAfter")} · ${afterName}`;
  pillAfter.title = opts.after.name;

  root.append(afterLayer, beforeLayer, divider, handle, pillBefore, pillAfter);

  if (opts.showExpand) {
    const expand = document.createElement("button");
    expand.type = "button";
    expand.className = "cmp-expand-btn";
    expand.dataset.tap = "";
    expand.dataset.act = "open-media-compare";
    expand.setAttribute("data-testid", "compare-expand-btn");
    expand.setAttribute("aria-label", t("media.compareExpand"));
    expand.append(expandIconSvg(), document.createTextNode(t("media.expand")));
    expand.addEventListener("pointerdown", (e) => e.stopPropagation());
    root.appendChild(expand);
  }

  const applyPct = (next: number, notify = true): void => {
    pct = clampComparePct(next);
    const rightInset = Math.max(0, Math.min(100, 100 - pct));
    beforeLayer.style.clipPath = `inset(0 ${rightInset}% 0 0)`;
    divider.style.left = `${pct}%`;
    handle.style.left = `${pct}%`;
    root.dataset.pct = String(pct);
    handle.setAttribute("aria-valuenow", String(Math.round(pct)));
    if (notify) opts.onPctChange?.(pct);
  };
  applyPct(pct, false);

  let activePid: number | null = null;
  let downX = 0;
  let downY = 0;
  let moved = false;
  let startedOnHandle = false;
  let deferredJump = false;
  const TAP_MOVE_LIMIT_PX = 8;
  const updateFromClientX = (clientX: number): void => {
    const rect = root.getBoundingClientRect();
    applyPct(percentFromClientX(clientX, rect.left, rect.width));
  };

  root.addEventListener("pointerdown", (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest(".cmp-expand-btn, select, button")) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    activePid = e.pointerId;
    downX = e.clientX;
    downY = e.clientY;
    moved = false;
    startedOnHandle = !!target?.closest(".cmp-handle, [role=slider]");
    deferredJump = Boolean(opts.isHudHidden?.()) && !startedOnHandle;
    beginCompareDrag(e.pointerId);
    root.classList.add("is-dragging");
    try {
      root.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
    if (!deferredJump) updateFromClientX(e.clientX);
  });

  root.addEventListener("pointermove", (e) => {
    if (activePid !== e.pointerId) return;
    e.stopPropagation();
    e.preventDefault();
    if (!moved && Math.hypot(e.clientX - downX, e.clientY - downY) > TAP_MOVE_LIMIT_PX) {
      moved = true;
    }
    if (!deferredJump || moved) updateFromClientX(e.clientX);
  });

  const finishDrag = (e: PointerEvent): void => {
    if (activePid !== e.pointerId) return;
    e.stopPropagation();
    const isPureSurfaceTap = e.type === "pointerup" && !moved && !startedOnHandle;
    activePid = null;
    deferredJump = false;
    endCompareDrag(e.pointerId);
    root.classList.remove("is-dragging");
    if (isPureSurfaceTap) opts.onTapSurface?.();
  };
  root.addEventListener("pointerup", finishDrag);
  root.addEventListener("pointercancel", finishDrag);
  root.addEventListener("lostpointercapture", finishDrag);

  root.addEventListener(
    "touchstart",
    (e) => {
      if ((e.target as HTMLElement | null)?.closest(".cmp-expand-btn, select, button")) return;
      e.stopPropagation();
    },
    { passive: true },
  );
  root.addEventListener(
    "touchmove",
    (e) => {
      if (activePid !== null) e.stopPropagation();
    },
    { passive: true },
  );
  root.addEventListener("click", (e) => {
    if ((e.target as HTMLElement | null)?.closest(".cmp-expand-btn")) return;
    e.stopPropagation();
  });

  handle.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 10 : 5;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      applyPct(pct - step);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      applyPct(pct + step);
    } else if (e.key === "Home") {
      e.preventDefault();
      e.stopPropagation();
      applyPct(0);
    } else if (e.key === "End") {
      e.preventDefault();
      e.stopPropagation();
      applyPct(100);
    }
  });

  return {
    root,
    setPct: (next) => applyPct(next, true),
    getPct: () => pct,
  };
}

export interface ComparePairBarOptions {
  images: readonly ComparableImage[];
  beforeIdx: number;
  afterIdx: number;
  variant: "card" | "fullscreen";
  onChange: (nextBeforeIdx: number, nextAfterIdx: number) => void;
}

/** Compact Before / After selector shown when a card has 3 or more comparable images. */
export function createComparePairBar(opts: ComparePairBarOptions): HTMLElement {
  const prefix = opts.variant === "fullscreen" ? "fs-" : "";
  const bar = document.createElement("div");
  bar.className = `cmp-pair-bar cmp-pair-${opts.variant}`;
  bar.dataset.compareSurface = "1";
  bar.setAttribute("data-testid", `${prefix}compare-pair-bar`);

  const stop = (e: Event) => e.stopPropagation();
  bar.addEventListener("pointerdown", stop);
  bar.addEventListener("pointermove", stop);
  bar.addEventListener("pointerup", stop);
  bar.addEventListener("click", stop);

  const buildSelect = (role: "before" | "after", current: number): HTMLSelectElement => {
    const sel = document.createElement("select");
    sel.className = "cmp-pair-select";
    sel.setAttribute("data-testid", `${prefix}compare-select-${role}`);
    sel.setAttribute("aria-label", role === "before" ? t("media.compareSelectBefore") : t("media.compareSelectAfter"));
    opts.images.forEach((item, i) => {
      const opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = `${i + 1}. ${shortAssetLabel(item.asset, `#${i + 1}`)}`;
      if (i === current) opt.selected = true;
      sel.appendChild(opt);
    });
    return sel;
  };

  const beforeSel = buildSelect("before", opts.beforeIdx);
  const afterSel = buildSelect("after", opts.afterIdx);

  beforeSel.addEventListener("change", () => {
    const nextA = Number(beforeSel.value);
    const nextB = nextA === opts.afterIdx ? opts.beforeIdx : opts.afterIdx;
    opts.onChange(nextA, nextB);
  });
  afterSel.addEventListener("change", () => {
    const nextB = Number(afterSel.value);
    const nextA = nextB === opts.beforeIdx ? opts.afterIdx : opts.beforeIdx;
    opts.onChange(nextA, nextB);
  });

  const beforeWrap = document.createElement("label");
  beforeWrap.className = "cmp-pair-slot";
  const bTag = document.createElement("span");
  bTag.className = "cmp-pair-tag";
  bTag.textContent = t("media.compareBefore");
  beforeWrap.append(bTag, beforeSel);

  const afterWrap = document.createElement("label");
  afterWrap.className = "cmp-pair-slot";
  const aTag = document.createElement("span");
  aTag.className = "cmp-pair-tag";
  aTag.textContent = t("media.compareAfter");
  afterWrap.append(aTag, afterSel);

  bar.append(beforeWrap, afterWrap);
  return bar;
}
