// SwipeDuck's own marks for the incident report, on the same 24-unit grid and drawn by icon() like every other one.
// The outline opens as the weight drops: closed (critical), a corner gone (structural), broken all round (minor).

export const incidentIcons = {
  incident_critical: [
    ["path", { d: "M8.7 3h6.6L21 8.7v6.6L15.3 21H8.7L3 15.3V8.7z" }],
    ["path", { d: "M12 7.6v5M12 16.3h.01" }],
  ],
  // A frame with one quarter missing; the loose corner shows where it belongs.
  incident_structural: [
    ["path", { d: "M12 21H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v6h-9z" }],
    ["path", { d: "M21 17v1a3 3 0 0 1-3 3h-1" }],
  ],
  incident_minor: [
    ["circle", { cx: "12", cy: "12", r: "9", pathLength: "60", "stroke-dasharray": "7 5" }],
    ["path", { d: "M7.8 12.8c1.4-2.2 2.8-2 4.2-.8s2.8 1.4 4.2-.8" }],
  ],
  incident_report: [
    ["path", { d: "M5 21.5v-18" }],
    ["path", { d: "M5 4.5h14L15.7 9l3.3 4.5H5" }],
  ],
} as const;
