// 分からん: one picture per reason, named clarify_<id in src/shared/clarify-reasons.ts>, and one per way to show it,
// named show_<id in CLARIFY_VISUAL_STYLES>. Drawn for this sheet on the same 24px grid as the Lucide icons; the parts
// without a stroke are the soft fill inside the line.
export const clarifyIcons = {
  clarify_term: [
    ["path", { fill: "currentColor", "fill-opacity": ".16", stroke: "none", d: "M3 6.5C6 5 9 5.2 12 7v13c-3-1.8-6-2-9-.5z" }],
    ["path", { d: "M12 7v13c3-1.8 6-2 9-.5V15M12 7c-3-1.8-6-2-9-.5v13c3-1.5 6-1.3 9 .5" }],
    ["path", { d: "M15.8 4.6a2.3 2.3 0 1 1 3.5 1.9c-.8.5-1.2.9-1.2 1.7" }],
    ["circle", { fill: "currentColor", stroke: "none", cx: "18.1", cy: "11.3", r: "1.2" }],
  ],
  clarify_visual: [
    ["rect", { fill: "currentColor", "fill-opacity": ".16", stroke: "none", x: "3", y: "4.5", width: "18", height: "15", rx: "3" }],
    ["rect", { x: "3", y: "4.5", width: "18", height: "15", rx: "3" }],
    ["path", { d: "m3.5 17 4.7-5 3.8 4 2.5-2.5 6 5" }],
    ["circle", { fill: "currentColor", stroke: "none", cx: "15.7", cy: "9", r: "1.6" }],
  ],
  clarify_dense: [
    ["rect", { fill: "currentColor", "fill-opacity": ".16", stroke: "none", x: "3.5", y: "2.5", width: "17", height: "19", rx: "2.5" }],
    ["rect", { x: "3.5", y: "2.5", width: "17", height: "19", rx: "2.5" }],
    ["path", { d: "M7 6.5h10M7 9.3h10M7 12.1h10M7 14.9h10M7 17.7h10", "stroke-width": "1.6" }],
  ],
  clarify_access: [
    ["path", { fill: "currentColor", "fill-opacity": ".16", stroke: "none", d: "M2.5 12C5 7.5 8.3 5.5 12 5.5s7 2 9.5 6.5c-2.5 4.5-5.8 6.5-9.5 6.5S5 16.5 2.5 12z" }],
    ["path", { d: "M9.8 5.7A9 9 0 0 1 12 5.5c3.7 0 7 2 9.5 6.5a16 16 0 0 1-2.4 3.3M15 18a9 9 0 0 1-3 .5c-3.7 0-7-2-9.5-6.5a15 15 0 0 1 3.6-4.3M4 4l16 16" }],
  ],
  clarify_consequence: [
    ["circle", { fill: "currentColor", "fill-opacity": ".16", stroke: "none", cx: "5", cy: "12", r: "2.5" }],
    ["circle", { cx: "5", cy: "12", r: "2.5" }],
    ["path", { d: "M7.5 12h1.5c4 0 3-6 7.5-6h3.5M9 12c4 0 3 6 7.5 6h3.5M17.5 3.2 20.5 6l-3 2.8M17.5 15.2l3 2.8-3 2.8" }],
  ],
  clarify_verify: [
    ["circle", { fill: "currentColor", "fill-opacity": ".16", stroke: "none", cx: "10.5", cy: "10.5", r: "7.5" }],
    ["circle", { cx: "10.5", cy: "10.5", r: "7.5" }],
    ["path", { d: "m16 16 5.5 5.5M10.5 6.8v4" }],
    ["circle", { fill: "currentColor", stroke: "none", cx: "10.5", cy: "14", r: "1.25" }],
  ],
  clarify_discuss: [
    ["path", { fill: "currentColor", "fill-opacity": ".16", stroke: "none", d: "M5 3h8a2.5 2.5 0 0 1 2.5 2.5V10A2.5 2.5 0 0 1 13 12.5H8L4.5 15.3v-2.9A2.5 2.5 0 0 1 2.5 10V5.5A2.5 2.5 0 0 1 5 3z" }],
    ["path", { d: "M5 3h8a2.5 2.5 0 0 1 2.5 2.5V10A2.5 2.5 0 0 1 13 12.5H8L4.5 15.3v-2.9A2.5 2.5 0 0 1 2.5 10V5.5A2.5 2.5 0 0 1 5 3zM19 8.5A2.5 2.5 0 0 1 21.5 11v4.5a2.5 2.5 0 0 1-2 2.4v3L16 18h-3.5a2.5 2.5 0 0 1-2.3-1.5" }],
  ],
  clarify_remix: [
    ["path", { fill: "currentColor", "fill-opacity": ".55", stroke: "none", d: "M10.7 10.6a5.2 5.2 0 0 1 0 8 5.2 5.2 0 0 1 0-8z" }],
    ["circle", { cx: "7.5", cy: "14.6", r: "5.2" }],
    ["circle", { cx: "14", cy: "14.6", r: "5.2" }],
    ["path", { d: "M20 2v6M17 5h6" }],
  ],
  clarify_reframe: [
    ["path", { d: "M20.5 12a8.5 8.5 0 1 1-2.7-6.2M20.8 2.5v4.3h-4.3" }],
    ["path", { d: "M9.7 9.7a2.4 2.4 0 1 1 3.6 2c-.9.5-1.3.9-1.3 1.7" }],
    ["circle", { fill: "currentColor", stroke: "none", cx: "12", cy: "16.5", r: "1.2" }],
  ],
  show_auto: [
    ["path", { d: "M12 3.5 13.9 9l5.6 2-5.6 2L12 18.5 10.1 13l-5.6-2 5.6-2zM19 16.5v4M17 18.5h4" }],
  ],
  show_compare: [
    ["rect", { x: "3", y: "5", width: "7.5", height: "14", rx: "2" }],
    ["rect", { x: "13.5", y: "5", width: "7.5", height: "14", rx: "2" }],
  ],
  show_illustration: [
    ["rect", { x: "3", y: "4", width: "18", height: "16", rx: "2.5" }],
    ["path", { d: "M3 12h18M13.5 4l-2.5 8M10 12l2 8" }],
  ],
  show_video: [
    ["rect", { x: "3", y: "5", width: "18", height: "14", rx: "3" }],
    ["path", { d: "m10 9.3 4.7 2.7-4.7 2.7z" }],
  ],
  show_prototype: [
    ["path", { d: "M9 11.5V5.3a1.8 1.8 0 0 1 3.6 0V11l4.9 1a2.5 2.5 0 0 1 2 2.9l-.6 3.1a4 4 0 0 1-3.9 3.2h-2.2a4 4 0 0 1-3.2-1.6L5.6 14.5a1.7 1.7 0 0 1 2.6-2.1L9 13.3" }],
  ],
} as const;
