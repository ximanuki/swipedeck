// Proposal B SVG ring builders (strict DOM createElementNS construction only).
// Orthogonal composition:
//   - self:   solid rotating arc (2.4s)
//   - worker: 2 opposing satellite dots on a subtle track (6.0s), NO solid ring
//   - both:   inner solid rotating arc (2.4s) + outer 2 opposing satellite dots (6.0s)

import { PROPOSAL_B_SATELLITE_DOTS, type RailMotionKind } from "../shared/rail-motion";

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function appendSolidArc(svg: SVGSVGElement, r: number, strokeWidth: string, trackWidth: string): void {
  svg.append(
    svgEl("circle", {
      cx: 16,
      cy: 16,
      r,
      fill: "none",
      stroke: "var(--rail-self-track)",
      "stroke-width": trackWidth,
    }),
  );
  const rot = svgEl("g", { class: "orbit-arc-rot" });
  rot.append(
    svgEl("circle", {
      cx: 16,
      cy: 16,
      r,
      fill: "none",
      stroke: "var(--rail-self-stroke)",
      "stroke-width": strokeWidth,
      "stroke-linecap": "round",
      "stroke-dasharray": "22 52",
    }),
  );
  svg.append(rot);
}

function appendSatelliteDots(svg: SVGSVGElement, r: number, dotR: number, withTrack: boolean): void {
  if (withTrack) {
    svg.append(
      svgEl("circle", {
        cx: 16,
        cy: 16,
        r,
        fill: "none",
        stroke: "var(--rail-worker-track)",
        "stroke-width": "1.15",
      }),
    );
  }
  const rot = svgEl("g", { class: "orbit-sat-rot" });
  const count = PROPOSAL_B_SATELLITE_DOTS;
  for (let i = 0; i < count; i++) {
    // -90deg (12 o'clock) & +90deg (6 o'clock): symmetrical and far from bottom-right badges (+45deg).
    const rad = ((-90 + (360 / count) * i) * Math.PI) / 180;
    const cx = (16 + r * Math.cos(rad)).toFixed(2);
    const cy = (16 + r * Math.sin(rad)).toFixed(2);
    rot.append(
      svgEl("circle", {
        cx,
        cy,
        r: dotR,
        class: "orbit-sat-dot",
        fill: "var(--rail-worker-dot)",
        stroke: "var(--rail-dot-halo)",
        "stroke-width": "0.65",
      }),
    );
  }
  svg.append(rot);
}

/** ② Background-worker-only SVG: subtle circular track + 2 opposing satellite dots (6.0s). No solid ring. */
export function workerOrbitSvg(opts: { size?: number; cls?: string } = {}): SVGSVGElement {
  const size = opts.size ?? 31;
  const svg = svgEl("svg", {
    class: opts.cls ?? "orbit-sat",
    width: size,
    height: size,
    viewBox: "0 0 32 32",
    "aria-hidden": "true",
    "data-rail-motion": "worker",
  }) as SVGSVGElement;
  appendSatelliteDots(svg, 12.2, 1.95, true);
  return svg;
}

/** ③ Additive both-working SVG: inner solid rotating arc (2.4s) + outer 2 opposing satellite dots (6.0s). */
export function bothOrbitSvg(opts: { size?: number; cls?: string } = {}): SVGSVGElement {
  const size = opts.size ?? 31;
  const svg = svgEl("svg", {
    class: opts.cls ?? "orbit-arc orbit-both",
    width: size,
    height: size,
    viewBox: "0 0 32 32",
    "aria-hidden": "true",
    "data-rail-motion": "both",
  }) as SVGSVGElement;
  appendSolidArc(svg, 11.8, "1.85", "1.25");
  appendSatelliteDots(svg, 14.3, 1.8, false);
  return svg;
}

/** Matching Proposal B ring for the Agent Chat 36px header avatar (48px envelope) or 26px banner icon. */
export function chatMotionSvg(kind: Exclude<RailMotionKind, "idle">, size: number, cls: string): SVGSVGElement {
  if (kind === "worker") return workerOrbitSvg({ size, cls });
  if (kind === "both") return bothOrbitSvg({ size, cls });
  const svg = svgEl("svg", {
    class: cls,
    width: size,
    height: size,
    viewBox: "0 0 32 32",
    "aria-hidden": "true",
    "data-rail-motion": "self",
  }) as SVGSVGElement;
  appendSolidArc(svg, 12, "1.9", "1.35");
  return svg;
}
