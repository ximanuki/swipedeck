// SWIPEDECK color schemes: 6 curated presets × Light / Dark + a live OKLCH "custom" scheme.
// Pure data + re-exported color math (./color-engine), zero DOM dependencies.
// Every preset value below is mirrored 1:1 by html[data-scheme][data-mode] blocks in public/styles.css
// (tests/unit/themes.test.ts enforces the parity and every WCAG 2.1 threshold).

import {
  cloneCustomStore,
  DEFAULT_CUSTOM_THEME,
  deriveCustomPalette,
  sanitizeModePalette,
  type CustomModePalette,
  type CustomThemeStore,
  type PaletteTokens,
  type ThemeMode,
} from "./color-engine";

export * from "./color-engine";

export type PresetSchemeId = "smoke" | "sage" | "cobalt" | "sand" | "plum" | "ink";
export type ColorSchemeId = PresetSchemeId | "custom";
export type DensityMode = "standard" | "relaxed";
export type FontScale = "xs" | "sm" | "md" | "lg" | "xl";

export const FONT_SCALES = ["xs", "sm", "md", "lg", "xl"] as const;
export const FONT_SCALE_FACTORS: Record<FontScale, number> = {
  xs: 0.82,
  sm: 0.9,
  md: 1,
  lg: 1.15,
  xl: 1.3,
};

export interface ThemePrefs {
  scheme: ColorSchemeId;
  mode: ThemeMode;
  density: DensityMode;
  fontScale: FontScale;
  sound: boolean;
  lite?: boolean;
  custom: CustomThemeStore;
  /** Per-polarity "the user has made this custom palette their own" flag. */
  customEdited?: { light?: boolean; dark?: boolean };
}

export interface ColorSchemeSpec {
  id: PresetSchemeId;
  code: string;
  /** Display name (Smoke / Sage / Cobalt / Sand / Plum / Ink). */
  label: string;
  subtitle: string;
  /** Upper bound for OKLCH chroma on every non-red token (smoke is pure neutral; tinted presets keep surfaces <= 0.035). */
  maxAllowedChroma: number;
  light: PaletteTokens;
  dark: PaletteTokens;
}

export const DEFAULT_PREFS: ThemePrefs = {
  scheme: "ink",
  mode: "dark",
  density: "standard",
  fontScale: "md",
  sound: true,
  custom: cloneCustomStore(DEFAULT_CUSTOM_THEME),
  customEdited: { light: false, dark: false },
};

export const PREFS_STORAGE_KEY = "swipedeck.v2.prefs";
export const LEGACY_SKIN_KEY = "swipedeck.skin";

export const PRESET_SCHEME_IDS: readonly PresetSchemeId[] = ["smoke", "sage", "cobalt", "sand", "plum", "ink"] as const;
export const SCHEME_IDS: readonly ColorSchemeId[] = [...PRESET_SCHEME_IDS, "custom"] as const;
/** Custom scheme display name. */
export const CUSTOM_SCHEME_LABEL = "Custom";

/** Round 18 / 18b scheme ids -> Round 18c ids (stored prefs and ?scheme= keep working). */
export const SCHEME_ID_ALIASES: Readonly<Record<string, PresetSchemeId>> = {
  smoked: "smoke",
  celadon: "sage",
  nordic: "cobalt",
};

export const THEME_MODES: readonly ThemeMode[] = ["light", "dark"] as const;
export const DENSITY_MODES: readonly DensityMode[] = ["standard", "relaxed"] as const;

/** Round ≤ 17 layout styles -> Round 18 color scheme. */
export const LEGACY_STYLE_TO_SCHEME: Readonly<Record<string, PresetSchemeId>> = {
  "braun-tactile": "smoke",
  "graphite-editorial": "smoke",
  "smoked-slate": "smoke",
  "darkroom-silver": "sand",
  "studio-terminal": "smoke",
};

/** Legacy localStorage("swipedeck.skin") / ?skin= values. */
export const LEGACY_SKIN_MAP: Readonly<Record<string, { scheme: PresetSchemeId; mode: ThemeMode }>> = {
  darkroom: { scheme: "sand", mode: "dark" },
  yoruneko: { scheme: "sand", mode: "dark" },
  ringisho: { scheme: "smoke", mode: "light" },
  ringi: { scheme: "smoke", mode: "light" },
  mochi: { scheme: "smoke", mode: "light" },
  soda: { scheme: "smoke", mode: "light" },
  instrument: { scheme: "smoke", mode: "dark" },
  "smoked-capsule": { scheme: "smoke", mode: "dark" },
};

export const COLOR_SCHEMES: readonly ColorSchemeSpec[] = [
  {
    id: "smoke",
    code: "01",
    label: "Smoke",
    subtitle: "Pure neutral gray × layered deck depth",
    maxAllowedChroma: 0.002,
    light: {
      mode: "light",
      canvas: "#D6D6D6",
      card: "#E6E6E6",
      cardBack1: "#DEDEDE",
      cardBack2: "#DBDBDB",
      well: "#DCDCDC",
      optionBg: "#DFDFDF",
      optionSelectedBg: "#F4F4F4",
      border: "#C3C3C3",
      borderStrong: "#A8A8A8",
      selectedAccentBar: "#171717",
      inkPrimary: "#141414",
      inkSecondary: "#444444",
      inkMuted: "#535353",
      tagNeutralBg: "#CFCFCF",
      tagNeutralInk: "#161616",
      tagSoftBg: "#DADADA",
      tagSoftInk: "#3C3C3C",
      ctaBg: "#1B1B1B",
      ctaInk: "#F2F2F2",
      dockBg: "#EAEAEA",
      dockBtnBg: "#DCDCDC",
      dockBtnInk: "#1A1A1A",
      sheetBg: "#E4E4E4",
      sheetWellBg: "#D7D7D7",
      signalRed: "#D93626",
      ctaSignalRed: "#EE4B3C",
      optionSignalRed: "#D93626",
    },
    dark: {
      mode: "dark",
      canvas: "#252525",
      card: "#2E2E2E",
      cardBack1: "#2A2A2A",
      cardBack2: "#272727",
      well: "#272727",
      optionBg: "#343434",
      optionSelectedBg: "#3B3B3B",
      border: "#464646",
      borderStrong: "#5C5C5C",
      selectedAccentBar: "#F2F2F2",
      inkPrimary: "#F8F8F8",
      inkSecondary: "#CCCCCC",
      inkMuted: "#B2B2B2",
      tagNeutralBg: "#434343",
      tagNeutralInk: "#F4F4F4",
      tagSoftBg: "#373737",
      tagSoftInk: "#D2D2D2",
      ctaBg: "#F2F2F2",
      ctaInk: "#141414",
      dockBg: "#242424",
      dockBtnBg: "#333333",
      dockBtnInk: "#EFEFEF",
      sheetBg: "#2A2A2A",
      sheetWellBg: "#212121",
      signalRed: "#EE4B3C",
      ctaSignalRed: "#D93626",
      optionSignalRed: "#F55C4C",
    },
  },
  {
    id: "sage",
    code: "02",
    label: "Sage",
    subtitle: "Misty sage × deep glaze green",
    maxAllowedChroma: 0.12,
    light: {
      mode: "light",
      canvas: "#D0DBD5",
      card: "#E3ECE7",
      cardBack1: "#DAE4DF",
      cardBack2: "#D6E0DA",
      well: "#D5DFDA",
      optionBg: "#D8E2DD",
      optionSelectedBg: "#F0F6F3",
      border: "#BBC6C0",
      borderStrong: "#A1ABA5",
      selectedAccentBar: "#144B3C",
      inkPrimary: "#121513",
      inkSecondary: "#414543",
      inkMuted: "#505452",
      tagNeutralBg: "#C7D2CC",
      tagNeutralInk: "#141715",
      tagSoftBg: "#D3DDD8",
      tagSoftInk: "#393D3B",
      ctaBg: "#144B3C",
      ctaInk: "#F2FAF6",
      dockBg: "#E5ECE8",
      dockBtnBg: "#D5DFDA",
      dockBtnInk: "#181B19",
      sheetBg: "#DEE7E2",
      sheetWellBg: "#CFDAD4",
      signalRed: "#D93626",
      ctaSignalRed: "#FF6B5B",
      optionSignalRed: "#D93626",
    },
    dark: {
      mode: "dark",
      canvas: "#1A2320",
      card: "#232E2A",
      cardBack1: "#1F2925",
      cardBack2: "#1D2623",
      well: "#212926",
      optionBg: "#2E3633",
      optionSelectedBg: "#383C3B",
      border: "#3F4945",
      borderStrong: "#555F5B",
      selectedAccentBar: "#78D0B2",
      inkPrimary: "#F5F9F8",
      inkSecondary: "#C8CECC",
      inkMuted: "#AEB3B2",
      tagNeutralBg: "#3C4642",
      tagNeutralInk: "#F1F5F4",
      tagSoftBg: "#313936",
      tagSoftInk: "#CED4D2",
      ctaBg: "#78D0B2",
      ctaInk: "#0D1915",
      dockBg: "#1F2624",
      dockBtnBg: "#2D3532",
      dockBtnInk: "#ECF0EF",
      sheetBg: "#252C29",
      sheetWellBg: "#1A2320",
      signalRed: "#EE4B3C",
      ctaSignalRed: "#B81D13",
      optionSignalRed: "#EE4B3C",
    },
  },
  {
    id: "cobalt",
    code: "03",
    label: "Cobalt",
    subtitle: "Cool blue-gray × deep cobalt",
    maxAllowedChroma: 0.12,
    light: {
      mode: "light",
      canvas: "#CFD7E3",
      card: "#E2E8F2",
      cardBack1: "#D9E0EB",
      cardBack2: "#D5DCE7",
      well: "#D5DDE8",
      optionBg: "#D8E0EB",
      optionSelectedBg: "#F0F4FB",
      border: "#BCC4D0",
      borderStrong: "#A1A9B4",
      selectedAccentBar: "#1A427A",
      inkPrimary: "#121417",
      inkSecondary: "#414449",
      inkMuted: "#505358",
      tagNeutralBg: "#C8D0DC",
      tagNeutralInk: "#141619",
      tagSoftBg: "#D3DBE6",
      tagSoftInk: "#393C41",
      ctaBg: "#1A427A",
      ctaInk: "#F3F7FD",
      dockBg: "#E5EBF3",
      dockBtnBg: "#D5DDE8",
      dockBtnInk: "#181A1D",
      sheetBg: "#DEE5EF",
      sheetWellBg: "#D0D8E4",
      signalRed: "#D93626",
      ctaSignalRed: "#FF6B5B",
      optionSignalRed: "#D93626",
    },
    dark: {
      mode: "dark",
      canvas: "#1A202B",
      card: "#232B39",
      cardBack1: "#1F2633",
      cardBack2: "#1D232F",
      well: "#222731",
      optionBg: "#2E343F",
      optionSelectedBg: "#383B41",
      border: "#3F4653",
      borderStrong: "#555C6A",
      selectedAccentBar: "#89B8FA",
      inkPrimary: "#F5F8FE",
      inkSecondary: "#C9CCD3",
      inkMuted: "#AFB2B9",
      tagNeutralBg: "#3D4350",
      tagNeutralInk: "#F1F4FA",
      tagSoftBg: "#313742",
      tagSoftInk: "#CED2D9",
      ctaBg: "#89B8FA",
      ctaInk: "#0D1522",
      dockBg: "#20242C",
      dockBtnBg: "#2D333E",
      dockBtnInk: "#ECEFF5",
      sheetBg: "#252A33",
      sheetWellBg: "#1B212C",
      signalRed: "#EE4B3C",
      ctaSignalRed: "#B81D13",
      optionSignalRed: "#EE4B3C",
    },
  },
  {
    id: "sand",
    code: "04",
    label: "Sand",
    subtitle: "Warm limestone × fired bronze",
    maxAllowedChroma: 0.12,
    light: {
      mode: "light",
      canvas: "#DCD6CB",
      card: "#ECE7DE",
      cardBack1: "#E5DFD5",
      cardBack2: "#E1DBD1",
      well: "#E1DCD2",
      optionBg: "#E4DFD5",
      optionSelectedBg: "#F7F4EE",
      border: "#C8C2B8",
      borderStrong: "#ADA79D",
      selectedAccentBar: "#573B1A",
      inkPrimary: "#151411",
      inkSecondary: "#464440",
      inkMuted: "#55534F",
      tagNeutralBg: "#D4CEC4",
      tagNeutralInk: "#171613",
      tagSoftBg: "#DFDAD0",
      tagSoftInk: "#3E3C38",
      ctaBg: "#573B1A",
      ctaInk: "#FAF6F0",
      dockBg: "#EEEAE2",
      dockBtnBg: "#E1DCD2",
      dockBtnInk: "#1B1A17",
      sheetBg: "#E8E4DB",
      sheetWellBg: "#DCD6CC",
      signalRed: "#D93626",
      ctaSignalRed: "#FF6B5B",
      optionSignalRed: "#D93626",
    },
    dark: {
      mode: "dark",
      canvas: "#221F1B",
      card: "#2C2823",
      cardBack1: "#27241F",
      cardBack2: "#25221D",
      well: "#292723",
      optionBg: "#363430",
      optionSelectedBg: "#3C3B39",
      border: "#494641",
      borderStrong: "#5F5C57",
      selectedAccentBar: "#E5BC7E",
      inkPrimary: "#F9F8F6",
      inkSecondary: "#CECCC9",
      inkMuted: "#B4B2AF",
      tagNeutralBg: "#46433E",
      tagNeutralInk: "#F5F4F2",
      tagSoftBg: "#393733",
      tagSoftInk: "#D4D2CF",
      ctaBg: "#E5BC7E",
      ctaInk: "#17120B",
      dockBg: "#262421",
      dockBtnBg: "#35332F",
      dockBtnInk: "#F0EFED",
      sheetBg: "#2C2A26",
      sheetWellBg: "#24211D",
      signalRed: "#EE4B3C",
      ctaSignalRed: "#B81D13",
      optionSignalRed: "#EE4B3C",
    },
  },
  {
    id: "plum",
    code: "05",
    label: "Plum",
    subtitle: "Ink violet × dusk wisteria",
    maxAllowedChroma: 0.12,
    light: {
      mode: "light",
      canvas: "#D7D2E0",
      card: "#E8E4F0",
      cardBack1: "#E0DCE9",
      cardBack2: "#DCD7E5",
      well: "#DEDAE6",
      optionBg: "#E1DDE9",
      optionSelectedBg: "#F5F3FA",
      border: "#C5C0CE",
      borderStrong: "#AAA5B3",
      selectedAccentBar: "#4A306D",
      inkPrimary: "#151317",
      inkSecondary: "#454348",
      inkMuted: "#545257",
      tagNeutralBg: "#D1CCDA",
      tagNeutralInk: "#171519",
      tagSoftBg: "#DCD8E4",
      tagSoftInk: "#3D3B40",
      ctaBg: "#4A306D",
      ctaInk: "#F7F4FC",
      dockBg: "#ECE8F2",
      dockBtnBg: "#DEDAE6",
      dockBtnInk: "#1B191D",
      sheetBg: "#E6E2ED",
      sheetWellBg: "#D9D4E2",
      signalRed: "#D93626",
      ctaSignalRed: "#FF6B5B",
      optionSignalRed: "#D93626",
    },
    dark: {
      mode: "dark",
      canvas: "#201C28",
      card: "#2B2535",
      cardBack1: "#26212F",
      cardBack2: "#231F2C",
      well: "#292530",
      optionBg: "#36323E",
      optionSelectedBg: "#3C3A40",
      border: "#484351",
      borderStrong: "#5E5968",
      selectedAccentBar: "#C4ACED",
      inkPrimary: "#F9F7FD",
      inkSecondary: "#CDCBD2",
      inkMuted: "#B3B1B8",
      tagNeutralBg: "#45404E",
      tagNeutralInk: "#F5F3F9",
      tagSoftBg: "#393541",
      tagSoftInk: "#D3D1D8",
      ctaBg: "#C4ACED",
      ctaInk: "#140F1E",
      dockBg: "#25222B",
      dockBtnBg: "#35313C",
      dockBtnInk: "#F0EEF4",
      sheetBg: "#2B2832",
      sheetWellBg: "#231F2B",
      signalRed: "#EE4B3C",
      ctaSignalRed: "#B81D13",
      optionSignalRed: "#EE4B3C",
    },
  },
  {
    id: "ink",
    code: "06",
    label: "Ink",
    subtitle: "Obsidian glass and porcelain",
    maxAllowedChroma: 0.22,
    light: {
      mode: "light",
      canvas: "#ECEBE8",
      card: "#FAF9F6",
      cardBack1: "#F5F4F1",
      cardBack2: "#F1F0ED",
      well: "#F3F2EF",
      optionBg: "#F3F2EF",
      optionSelectedBg: "#EAE8F4",
      border: "#DEDDDC",
      borderStrong: "#C4C3C6",
      selectedAccentBar: "#242329",
      inkPrimary: "#19181B",
      inkSecondary: "#413F45",
      inkMuted: "#5A5860",
      tagNeutralBg: "#EAE9E7",
      tagNeutralInk: "#201E23",
      tagSoftBg: "#EDECE9",
      tagSoftInk: "#424046",
      ctaBg: "#242329",
      ctaInk: "#F9F8F4",
      dockBg: "#F8F7F4",
      dockBtnBg: "#EDECE9",
      dockBtnInk: "#19181B",
      sheetBg: "#FAF9F6",
      sheetWellBg: "#F1F0ED",
      signalRed: "#D93626",
      ctaSignalRed: "#FF6B5B",
      optionSignalRed: "#D93626",
    },
    dark: {
      mode: "dark",
      canvas: "#080809",
      card: "#101012",
      cardBack1: "#161618",
      cardBack2: "#111113",
      well: "#141415",
      optionBg: "#19191B",
      optionSelectedBg: "#242434",
      border: "#2A292D",
      borderStrong: "#414045",
      selectedAccentBar: "#F5EFE6",
      inkPrimary: "#F7F3ED",
      inkSecondary: "#D2CFCC",
      inkMuted: "#ADAAAF",
      tagNeutralBg: "#303033",
      tagNeutralInk: "#F5F2EE",
      tagSoftBg: "#29292E",
      tagSoftInk: "#E0DDE0",
      ctaBg: "#F5EFE6",
      ctaInk: "#191719",
      dockBg: "#101012",
      dockBtnBg: "#202023",
      dockBtnInk: "#F5F2EE",
      sheetBg: "#151517",
      sheetWellBg: "#202023",
      signalRed: "#FF7169",
      ctaSignalRed: "#B81D13",
      optionSignalRed: "#FF7169",
    },
  },
] as const;

export function isPresetScheme(id: unknown): id is PresetSchemeId {
  return typeof id === "string" && (PRESET_SCHEME_IDS as readonly string[]).includes(id);
}

export function isFontScale(v: unknown): v is FontScale {
  return typeof v === "string" && (FONT_SCALES as readonly string[]).includes(v);
}

export function normalizeFontScale(v: unknown, fallback: FontScale = DEFAULT_PREFS.fontScale): FontScale {
  return isFontScale(v) ? v : fallback;
}

export function parseFontScaleParam(raw: string | null | undefined): FontScale | null {
  return isFontScale(raw) ? raw : null;
}

export function getSchemeSpec(id: PresetSchemeId): ColorSchemeSpec {
  return COLOR_SCHEMES.find((s) => s.id === id) ?? COLOR_SCHEMES[0]!;
}

export function getPalette(scheme: PresetSchemeId, mode: ThemeMode): PaletteTokens {
  return getSchemeSpec(scheme)[mode];
}

/** The palette a set of prefs paints with (presets from the table, custom derived live). */
export function resolvePalette(prefs: Pick<ThemePrefs, "scheme" | "mode" | "custom">): PaletteTokens {
  if (prefs.scheme === "custom") {
    const mode: ThemeMode = prefs.mode === "dark" ? "dark" : "light";
    return deriveCustomPalette(sanitizeModePalette(prefs.custom?.[mode], DEFAULT_CUSTOM_THEME[mode]), mode);
  }
  return getPalette(isPresetScheme(prefs.scheme) ? prefs.scheme : "smoke", prefs.mode);
}


/** A preset's polarity as a 4-color custom palette (verbatim, no overrides) — used by Custom seeding and "既存案からコピー". */
export function presetToCustomPalette(scheme: PresetSchemeId, mode: ThemeMode): CustomModePalette {
  const p = getPalette(scheme, mode);
  return {
    canvas: p.canvas,
    card: p.card,
    text: p.inkPrimary,
    accent: p.ctaBg,
    autoGuard: false,
    border: null,
    optionBg: null,
    optionSelectedBg: null,
    dockBg: null,
  };
}
