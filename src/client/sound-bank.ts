import type { SfxCue } from "./fx";

export const recorded = ["pearl", "touch", "nocturne", "velvet", "chord", "phase", "keys", "relay", "snap", "pixel"] as const;
export const timbres = [...recorded, "original"] as const;
export type Timbre = (typeof timbres)[number];
export type CueMap = Partial<Record<SfxCue, Timbre | "off">>;

export function defaultTimbre(id?: string): Timbre {
  switch (id) {
    case "mist": case "porcelain": return "pearl";
    case "onair": return "original";
    case "night": return "nocturne";
    case "dawn": case "bloom": return "chord";
    case "sky": return "touch";
    case "marine": return "velvet";
    case "halo": return "phase";
    case "carbon": return "relay";
    case "terminal": return "keys";
    case "stack": return "snap";
    case "daily": return "original";
    case "eight": return "pixel";
    default: return "original";
  }
}

/** Theme-specific direction. A user-selected bank replaces these defaults;
 * explicit per-action choices (including silence) always have the last word. */
export function themeCues(id?: string): CueMap {
  switch (id) {
    case "mist": return { sheet: "touch" };
    case "dawn": return { tick: "touch", sheet: "pearl", clear: "pearl" };
    case "marine": return { tick: "touch", undo: "phase", clear: "pearl" };
    case "sky": return { sheet: "off", clear: "chord" };
    case "bloom": return { sheet: "velvet", thud: "velvet", undo: "pearl" };
    case "halo": return { tick: "pearl", sheet: "touch", clear: "pearl" };
    case "porcelain": return { tick: "touch", clear: "chord", undo: "touch" };
    case "carbon": return { sheet: "off", tick: "keys", reject: "snap", clear: "pearl" };
    case "terminal": return { sheet: "off", thud: "relay", clear: "phase" };
    case "stack": return { sheet: "touch", clear: "keys" };
    default: return {};
  }
}
