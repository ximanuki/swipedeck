// Programmatic verification of SWIPEDECK Round 18 color schemes: 6 curated presets × Light/Dark
// (+ the live OKLCH Custom scheme), WCAG 2.1 AA/AAA + SC 1.4.11 Signal Red contrast, exact CSS token
// parity with public/styles.css, the generated skin-init.js bootstrap, C1 icon/favicon,
// zero U+2699 gear glyphs, and zero banned pink/brick washes.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { inflateSync } from "node:zlib";
import { renderIcon, renderMaskableIcon } from "../../scripts/build";
import { confirmModeFor, newCardUi } from "../../src/client/card-view";
import { buildSandboxDeck } from "../../src/server/sandbox-deck";
import {
  COLOR_SCHEMES,
  contrastRatio,
  cloneCustomStore,
  mixHex,
  nearestAlongHue,
  CUSTOM_ADV_KEYS,
  DEFAULT_CUSTOM_THEME,
  isDarkSurface,
  parseStrictHex,
  presetToCustomPalette,
  relativeLuminance,
  parseHex,
  sanitizeCustomStore,
  type CustomModePalette,
  DEFAULT_PREFS,
  DENSITY_MODES,
  FONT_SCALES,
  FONT_SCALE_FACTORS,
  isFontScale,
  normalizeFontScale,
  parseFontScaleParam,
  deriveCustomPalette,
  normalizeHex,
  oklchToHex,
  PALETTE_CSS_VARS,
  paletteToCssVars,
  PREFS_STORAGE_KEY,
  PRESET_SCHEME_IDS,
  CUSTOM_SCHEME_LABEL,
  rgbToOklch,
  SCHEME_ID_ALIASES,
  SCHEME_IDS,
  THEME_MODES,
  type PaletteTokens,
} from "../../src/shared/themes";
import { createApp } from "../../src/server/index";
import { buildAllowedHosts } from "../../src/server/security";
import { ASSET_VERSION } from "../../src/client/build-meta";
import { clientSource } from "./helpers/client-source";

const ROOT = resolve(import.meta.dir, "../..");
const V = `v=${ASSET_VERSION}`;

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "dist" || name === "icons" || name === "sandbox") continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, out);
    else if (/\.(html|css|js|ts)$/.test(name)) out.push(full);
  }
  return out;
}

/** Every WCAG 2.1 threshold a palette must hold. `ctaMin` is 7.0 for presets, 5.5 for the custom engine. */
function wcagChecks(t: PaletteTokens, ctaMin = 7.0): Array<[string, string, string, number]> {
  const checks: Array<[string, string, string, number]> = [];
  for (const bg of ["card", "canvas", "well", "optionBg", "sheetBg"] as const) checks.push([`inkPrimary/${bg}`, t.inkPrimary, t[bg], 11.5]);
  for (const ink of ["inkSecondary", "inkMuted"] as const) {
    for (const bg of ["card", "optionSelectedBg", "canvas", "well", "sheetBg", "sheetWellBg"] as const) checks.push([`${ink}/${bg}`, t[ink], t[bg], 4.5]);
  }
  checks.push(
    ["ctaInk/ctaBg", t.ctaInk, t.ctaBg, ctaMin],
    ["tagNeutralInk/tagNeutralBg", t.tagNeutralInk, t.tagNeutralBg, 7.0],
    ["tagSoftInk/tagSoftBg", t.tagSoftInk, t.tagSoftBg, 4.5],
    ["dockBtnInk/dockBtnBg", t.dockBtnInk, t.dockBtnBg, 7.0],
    ["selectedAccentBar/optionSelectedBg", t.selectedAccentBar, t.optionSelectedBg, 3.0],
    // Non-text Signal Red UI accents (>= 3.0:1)
    ["signalRed/card", t.signalRed, t.card, 3.0],
    ["signalRed/well", t.signalRed, t.well, 3.0],
    ["optionSignalRed/optionBg", t.optionSignalRed, t.optionBg, 3.0],
    ["optionSignalRed/optionSelectedBg", t.optionSignalRed, t.optionSelectedBg, 3.0],
    ["optionSignalRed/tagSoftBg", t.optionSignalRed, t.tagSoftBg, 3.0],
    ["ctaSignalRed/ctaBg", t.ctaSignalRed, t.ctaBg, 3.0],
  );
  return checks;
}

/** The rule whose selector starts a line (so `.undo-toast` never matches `body.x .undo-toast`). */
function cssBlock(css: string, selector: string): string | null {
  const at = css.indexOf(`\n${selector} {`);
  return at < 0 ? null : css.slice(at + 1, css.indexOf("}", at) + 1);
}

function cssVarsOf(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

const HEX_RE = /^#[0-9A-F]{6}$/;

describe("Round 18 color schemes: 6 curated presets × Light/Dark + Custom", () => {
  const css = readFileSync(join(ROOT, "public/styles.css"), "utf8");

  test("defines exactly 6 presets × 2 modes = 12 palettes, plus the custom scheme id", () => {
    expect(PRESET_SCHEME_IDS).toEqual(["smoke", "sage", "cobalt", "sand", "plum", "ink"]);
    expect(SCHEME_IDS).toEqual(["smoke", "sage", "cobalt", "sand", "plum", "ink", "custom"]);
    expect(THEME_MODES).toEqual(["light", "dark"]);
    expect(DENSITY_MODES).toEqual(["standard", "relaxed"]);
    expect(FONT_SCALES).toEqual(["xs", "sm", "md", "lg", "xl"]);
    expect(FONT_SCALE_FACTORS).toEqual({ xs: 0.82, sm: 0.9, md: 1, lg: 1.15, xl: 1.3 });
    expect(COLOR_SCHEMES.map((s) => s.id)).toEqual([...PRESET_SCHEME_IDS]);
    expect(COLOR_SCHEMES.map((s) => s.code)).toEqual(["01", "02", "03", "04", "05", "06"]);
    expect(COLOR_SCHEMES.map((s) => s.label)).toEqual(["Smoke", "Sage", "Cobalt", "Sand", "Plum", "Ink"]);
    expect(CUSTOM_SCHEME_LABEL).toBe("Custom");
    expect(SCHEME_ID_ALIASES).toEqual({ smoked: "smoke", celadon: "sage", nordic: "cobalt" });
    expect(COLOR_SCHEMES.flatMap((s) => [s.light, s.dark])).toHaveLength(12);
    expect(DEFAULT_PREFS).toEqual({ scheme: "ink", mode: "dark", density: "standard", fontScale: "md", sound: true, custom: cloneCustomStore(DEFAULT_CUSTOM_THEME), customEdited: { light: false, dark: false } });
    expect(DEFAULT_CUSTOM_THEME).toEqual({
      light: { canvas: "#F2F2F4", card: "#FFFFFF", text: "#111113", accent: "#1A427A", autoGuard: false },
      dark: { canvas: "#000000", card: "#121216", text: "#F5F5F7", accent: "#FF8A00", autoGuard: false },
    });
    expect(PREFS_STORAGE_KEY).toBe("swipedeck.v2.prefs");
    expect(PALETTE_CSS_VARS).toHaveLength(27);
  });

  test("spec anchor colors (canvas / card / CTA) are exactly as curated", () => {
    const anchors: Record<string, Record<string, [string, string, string, string]>> = {
      ink: { light: ["#ECEBE8", "#FAF9F6", "#242329", "#F9F8F4"], dark: ["#080809", "#101012", "#F5EFE6", "#191719"] },
      smoke: { light: ["#D6D6D6", "#E6E6E6", "#1B1B1B", "#F2F2F2"], dark: ["#252525", "#2E2E2E", "#F2F2F2", "#141414"] },
      sage: { light: ["#D0DBD5", "#E3ECE7", "#144B3C", "#F2FAF6"], dark: ["#1A2320", "#232E2A", "#78D0B2", "#0D1915"] },
      cobalt: { light: ["#CFD7E3", "#E2E8F2", "#1A427A", "#F3F7FD"], dark: ["#1A202B", "#232B39", "#89B8FA", "#0D1522"] },
      sand: { light: ["#DCD6CB", "#ECE7DE", "#573B1A", "#FAF6F0"], dark: ["#221F1B", "#2C2823", "#E5BC7E", "#17120B"] },
      plum: { light: ["#D7D2E0", "#E8E4F0", "#4A306D", "#F7F4FC"], dark: ["#201C28", "#2B2535", "#C4ACED", "#140F1E"] },
    };
    for (const spec of COLOR_SCHEMES) {
      for (const mode of THEME_MODES) {
        const [canvas, card, ctaBg, ctaInk] = anchors[spec.id]![mode]!;
        const t = spec[mode];
        expect([t.canvas, t.card, t.ctaBg, t.ctaInk], `${spec.id}/${mode}`).toEqual([canvas, card, ctaBg, ctaInk]);
        expect(t.mode).toBe(mode);
        if (spec.id !== "smoke") {
          expect(t.selectedAccentBar).toBe(ctaBg);
          expect(t.ctaSignalRed).toBe(mode === "light" ? "#FF6B5B" : "#B81D13");
        }
      }
    }
  });

  for (const spec of COLOR_SCHEMES) {
    for (const mode of THEME_MODES) {
      const t: PaletteTokens = spec[mode];

      test(`${spec.id}/${mode}: OKLCH chroma discipline (smoke C <= 0.002 everywhere; tinted surfaces <= 0.035)`, () => {
        for (const [key] of PALETTE_CSS_VARS) {
          if (/Red$/.test(key)) continue;
          const hex = t[key];
          expect(hex, `${spec.id}/${mode}.${key}`).toMatch(HEX_RE);
          const { C } = rgbToOklch(hex);
          expect(C, `${spec.id}/${mode}.${key}=${hex} C=${C.toFixed(4)}`).toBeLessThanOrEqual(spec.maxAllowedChroma);
          if (spec.id === "smoke") expect(C).toBeLessThanOrEqual(0.002);
          else if (!/^cta|^selectedAccent/.test(key)) expect(C, `${spec.id}/${mode}.${key} surface chroma`).toBeLessThanOrEqual(0.035);
        }
      });

      test(`${spec.id}/${mode}: every WCAG 2.1 threshold (text 11.5 / 4.5, CTA 7.0, tags, dock, ring 3.0, Signal Red 3.0)`, () => {
        for (const [label, fg, bg, min] of wcagChecks(t)) {
          const r = contrastRatio(fg, bg);
          expect(r, `${spec.id}/${mode} ${label} (${fg} on ${bg}) = ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(min);
        }
      });

      test(`${spec.id}/${mode}: exact 1:1 token parity with html[data-scheme="${spec.id}"][data-mode="${mode}"] in styles.css`, () => {
        const block = cssBlock(css, `html[data-scheme="${spec.id}"][data-mode="${mode}"]`);
        expect(block, "preset block exists").not.toBeNull();
        const vars = cssVarsOf(block!);
        expect(vars).toEqual(paletteToCssVars(t));
      });
    }
  }

  test(":root defaults equal 06 Ink · Dark, and the Smoked Slate geometry is unconditional", () => {
    const root = cssVarsOf(/:root \{([\s\S]*?)\n\}/.exec(css)![1]!);
    for (const [name, value] of Object.entries(paletteToCssVars(COLOR_SCHEMES.find(s => s.id === "ink")!.dark))) expect(root[name], name).toBe(value);
    expect(root).toMatchObject({
      "--font-display": "var(--font-lead)",
      "--headline-weight": "500",
      "--r-card": "18px",
      "--r-opt": "12px",
      "--r-well": "10px",
      "--r-pill": "999px",
      "--r-tag": "6px",
      "--r-btn": "999px",
      "--r-sheet": "22px",
      "--font-scale": "1",
      "--opt-gap": "8px",
    });
    for (const scale of FONT_SCALES) {
      expect(css).toContain(`html[data-font-scale="${scale}"] { --font-scale: ${FONT_SCALE_FACTORS[scale]}; }`);
    }
    expect(css).not.toContain("data-style");
    expect(css).not.toContain("--canvas-pattern");
    for (const dead of [".dock-strip-bg", ".card-switcher", ".sw-btn", ".sw-pos", ".dock-utils", ".dock-primary", ".dock-cta"]) {
      expect(css.includes(dead), `dead selector ${dead}`).toBe(false);
    }
    expect(css).toMatch(/\.arena \{[^}]*padding: 13px 14px 4px;/);
    expect(css).toMatch(/\.card-back-1,\n\.card-back-2 \{[^}]*display: block;/);
    expect(cssBlock(css, ".opt.is-selected")).toContain("border: 1.5px solid var(--selected-accent-bar);");
    expect(cssBlock(css, ".opt.is-selected")).not.toContain("border-left");
    expect(cssBlock(css, ".card-bottom-row")).toContain("display: flex;");
    expect(cssBlock(css, ".card-in-switcher")).toContain("display: inline-flex;");
    const bar = cssBlock(css, ".card-confirm-bar")!;
    for (const d of ["display: flex;", "background: var(--cta-bg);", "color: var(--cta-ink);", "border: 1px solid transparent;", "box-shadow: var(--cta-shadow);"]) expect(bar).toContain(d);
    expect(css).toContain(".card-confirm-bar:disabled { opacity: 0.45; cursor: default; }");
    expect(cssBlock(css, ".cc-label")).toContain("color: var(--cta-ink);");
    expect(cssBlock(css, ".cc-hint")).toContain("opacity: 0.84;");
    expect(cssBlock(css, ".cc-dot")).toContain("background: var(--cta-signal-red);");
    expect(cssBlock(css, ".card-confirm-bar .hold-sweep")).toContain("background: var(--cta-signal-red);");
    const grid = cssBlock(css, ".dock-grid")!;
    for (const d of ["height: 44px;", "border-radius: 999px;", "grid-template-columns: 0.85fr 0.85fr 1.05fr 1.25fr;", "grid-template-rows: 1fr;"]) expect(grid).toContain(d);
    expect(css).not.toMatch(/grid-template-rows: 3[48]px auto/);
    const toast = cssBlock(css, ".undo-toast")!;
    // M7: the toast floats above the dock capsule (never over its buttons).
    for (const d of ["bottom: calc(66px + var(--sab));", "padding: 7px 10px 6px;", "gap: 5px 8px;", "border-radius: 16px;", "grid-template-columns: minmax(0, 1fr) auto;"]) expect(toast).toContain(d);
    expect(css).toContain(".led, .led-face { overflow: visible; }");
  });
});

describe("OKLCH custom-scheme engine", () => {
  test("normalizeHex accepts #RGB / RGB / #RRGGBB / rrggbb and falls back otherwise", () => {
    expect(normalizeHex("#abc", "#000000")).toBe("#AABBCC");
    expect(normalizeHex("4a6fa5", "#000000")).toBe("#4A6FA5");
    expect(normalizeHex(" #EAB308 ", "#000000")).toBe("#EAB308");
    expect(normalizeHex("javascript:alert(1)", "#1a427a")).toBe("#1A427A");
    expect(normalizeHex("#12345", "nope")).toBe("#808080");
  });

  test("oklchToHex round-trips rgbToOklch and clamps out-of-gamut chroma while keeping L and H", () => {
    for (const hex of ["#000000", "#FFFFFF", "#808080", "#1A427A", "#E5BC7E", "#78D0B2", "#D93626", "#FFFF00"]) {
      const { L, C, H } = rgbToOklch(hex);
      expect(oklchToHex(L, C, H)).toBe(hex);
    }
    const wild = oklchToHex(0.7, 0.5, 145);
    expect(wild).toMatch(HEX_RE);
    const back = rgbToOklch(wild);
    expect(Math.abs(back.L - 0.7)).toBeLessThan(0.01);
    expect(Math.abs(back.H - 145)).toBeLessThan(2);
    expect(back.C).toBeLessThan(0.5);
  });

  const mk = (canvas: string, card: string, text: string, accent: string, extra: Partial<CustomModePalette> = {}): CustomModePalette => ({
    canvas,
    card,
    text,
    accent,
    autoGuard: false,
    ...extra,
  });

  test("Round 19 verbatim (autoGuard: false): canvas / card / text / accent / ring are EXACT hexes in Light and Dark", () => {
    const cases: Array<[string, string, string, string]> = [
      ["#000000", "#000000", "#FFFFFF", "#FF8A00"],
      ["#FFFFFF", "#FFFFFF", "#000000", "#FF8A00"],
      ["#000000", "#121216", "#86EFAC", "#FF8A00"],
      ["#FFFFFF", "#F7F7F7", "#000000", "#86EFAC"],
      ["#FF8A00", "#FFFFFF", "#000000", "#000000"],
      ["#86EFAC", "#000000", "#FFFFFF", "#FFFFFF"],
    ];
    for (const mode of THEME_MODES) {
      for (const [canvas, card, text, accent] of cases) {
        const p = deriveCustomPalette(mk(canvas, card, text, accent), mode);
        const tag = `${mode} ${canvas}/${card}/${text}/${accent}`;
        expect(p.mode).toBe(mode);
        expect(p.canvas, tag).toBe(canvas);
        expect(p.card, tag).toBe(card);
        expect(p.inkPrimary, tag).toBe(text);
        expect(p.ctaBg, tag).toBe(accent);
        expect(p.selectedAccentBar, tag).toBe(accent);
        expect(p.sheetBg, tag).toBe(card);
        expect(p.tagNeutralInk, tag).toBe(text);
        expect(p.dockBtnInk, tag).toBe(text);
        for (const [key] of PALETTE_CSS_VARS) expect(p[key], `${tag}.${key}`).toMatch(HEX_RE);
        // ctaInk: the higher-contrast of #111113 / #FAFAFA on the verbatim key.
        const best = contrastRatio("#111113", accent) >= contrastRatio("#FAFAFA", accent) ? "#111113" : "#FAFAFA";
        expect(p.ctaInk, tag).toBe(best);
      }
    }
  });

  test("Round 19: supporting tokens follow the ACTUAL card luminance (not the polarity) and keep the text hue", () => {
    // A dark card in Light mode and a bright card in Dark mode both derive like their real surface.
    const darkInLight = deriveCustomPalette(mk("#000000", "#121216", "#F5F5F7", "#FF8A00"), "light");
    const darkInDark = deriveCustomPalette(mk("#000000", "#121216", "#F5F5F7", "#FF8A00"), "dark");
    const lightInDark = deriveCustomPalette(mk("#F2F2F4", "#FFFFFF", "#111113", "#1A427A"), "dark");
    const lightInLight = deriveCustomPalette(mk("#F2F2F4", "#FFFFFF", "#111113", "#1A427A"), "light");
    const { mode: _a, ...dl } = darkInLight;
    const { mode: _b, ...dd } = darkInDark;
    expect(dl).toEqual(dd);
    const { mode: _c, ...ld } = lightInDark;
    const { mode: _d, ...ll } = lightInLight;
    expect(ld).toEqual(ll);
    expect(isDarkSurface("#121216")).toBe(true);
    expect(isDarkSurface("#FFFFFF")).toBe(false);
    // Light card: recessed well / option darker than the card; dark card: borders lighter than the card.
    const L = (h: string) => relativeLuminance(parseHex(h));
    expect(L(lightInLight.well)).toBeLessThan(L(lightInLight.card));
    expect(L(lightInLight.border)).toBeLessThan(L(lightInLight.card));
    expect(L(darkInDark.border)).toBeGreaterThan(L(darkInDark.card));
    expect(L(darkInDark.optionBg)).toBeGreaterThan(L(darkInDark.card));
    // Rear deck silhouette: stepped between card and canvas, distinct from both.
    for (const p of [darkInDark, lightInLight]) {
      expect(p.cardBack1).not.toBe(p.card);
      expect(p.cardBack2).not.toBe(p.cardBack1);
    }
    // card === canvas: the rear deck still differs from the canvas (lightness offset fallback).
    for (const [c, mode] of [["#000000", "dark"], ["#FFFFFF", "light"], ["#808080", "light"]] as const) {
      const same = deriveCustomPalette(mk(c, c, c === "#000000" ? "#FFFFFF" : "#000000", "#FF8A00"), mode);
      expect(contrastRatio(same.cardBack1, same.canvas), `${c} back1`).toBeGreaterThan(1.05);
      expect(contrastRatio(same.cardBack2, same.canvas), `${c} back2`).toBeGreaterThan(1.1);
    }
    // Phosphor text keeps its green hue in secondary / muted ink.
    const phosphor = deriveCustomPalette(mk("#000000", "#050A05", "#86EFAC", "#22C55E"), "dark");
    const hue = rgbToOklch("#86EFAC").H;
    for (const ink of [phosphor.inkSecondary, phosphor.inkMuted, phosphor.tagSoftInk]) {
      const o = rgbToOklch(ink);
      expect(o.C, ink).toBeGreaterThan(0.05);
      expect(Math.abs(o.H - hue), ink).toBeLessThan(8);
    }
    expect(contrastRatio(phosphor.inkSecondary, phosphor.card)).toBeGreaterThan(contrastRatio(phosphor.inkMuted, phosphor.card));
    // optionSelectedBg: a ~9% wash of the accent over the card.
    expect(lightInLight.optionSelectedBg).not.toBe(lightInLight.card);
    expect(rgbToOklch(lightInLight.optionSelectedBg).C).toBeGreaterThan(rgbToOklch(lightInLight.card).C);
  });

  test("Round 19: Signal Red never vanishes — a pure red key falls back to the CTA ink; reds stay >= 3:1 on real surfaces", () => {
    for (const mode of THEME_MODES) {
      for (const red of ["#FF0000", "#D93626", "#EE4B3C"]) {
        const p = deriveCustomPalette(mk("#FFFFFF", "#FFFFFF", "#000000", red), mode);
        expect(contrastRatio(p.ctaSignalRed, p.ctaBg), `${red}/${mode}`).toBeGreaterThanOrEqual(3.0);
        expect(p.ctaSignalRed).not.toBe(p.ctaBg);
      }
      const pureRed = deriveCustomPalette(mk("#FFFFFF", "#FFFFFF", "#000000", "#FF0000"), mode);
      expect(pureRed.ctaSignalRed).toBe(pureRed.ctaInk);
      for (const [canvas, card, text] of [["#000000", "#121216", "#F5F5F7"], ["#F2F2F4", "#FFFFFF", "#111113"], ["#000000", "#000000", "#FFFFFF"]] as const) {
        const p = deriveCustomPalette(mk(canvas, card, text, "#FF8A00"), mode);
        expect(contrastRatio(p.signalRed, p.card), `${card} signalRed`).toBeGreaterThanOrEqual(3.0);
        expect(contrastRatio(p.signalRed, p.well)).toBeGreaterThanOrEqual(3.0);
        expect(contrastRatio(p.optionSignalRed, p.optionBg)).toBeGreaterThanOrEqual(3.0);
        expect(contrastRatio(p.optionSignalRed, p.optionSelectedBg)).toBeGreaterThanOrEqual(3.0);
        expect(["#D93626", "#B81D13", "#EE4B3C", "#FF6B5B", "#FF5247"]).toContain(p.signalRed);
      }
    }
  });

  test("Round 19 autoGuard: true keeps the exact canvas / card and rescues readability along the chosen hues", () => {
    const sweepCards = ["#000000", "#121216", "#FFFFFF", "#F2F2F4", "#1A2B4C", "#FFF5D6", "#2E1A0F", "#E3F7EA"];
    const accents = ["#000000", "#FFFFFF", "#FF0000", "#FFFF00", "#00FF00", "#0000FF", "#FF8A00", "#86EFAC", "#1A427A"];
    const texts = ["#000000", "#FFFFFF", "#777777", "#86EFAC", "#1A427A"];
    let combos = 0;
    for (const mode of THEME_MODES) {
      for (const card of sweepCards) {
        for (const accent of accents) {
          for (const text of texts) {
            const canvas = isDarkSurface(card) ? "#000000" : "#E9E9EC";
            const p = deriveCustomPalette(mk(canvas, card, text, accent, { autoGuard: true }), mode);
            const tag = `${mode} card ${card} text ${text} accent ${accent}`;
            combos++;
            expect(p.canvas, tag).toBe(canvas);
            expect(p.card, tag).toBe(card);
            expect(contrastRatio(p.inkPrimary, p.card), `${tag} ink`).toBeGreaterThanOrEqual(7.0);
            for (const ink of [p.inkSecondary, p.inkMuted]) {
              for (const bg of [p.card, p.well, p.optionBg, p.optionSelectedBg]) expect(contrastRatio(ink, bg), `${tag} ${ink}/${bg}`).toBeGreaterThanOrEqual(4.5);
            }
            expect(contrastRatio(p.ctaInk, p.ctaBg), `${tag} cta ink`).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(p.ctaBg, p.card), `${tag} cta/card`).toBeGreaterThanOrEqual(3.0);
            expect(contrastRatio(p.selectedAccentBar, p.optionSelectedBg), `${tag} ring`).toBeGreaterThanOrEqual(3.0);
            expect(contrastRatio(p.ctaSignalRed, p.ctaBg), `${tag} cta red`).toBeGreaterThanOrEqual(3.0);
          }
        }
      }
    }
    expect(combos).toBe(2 * 8 * 9 * 5);
    // Already-readable choices stay verbatim under the guard.
    const fine = deriveCustomPalette(mk("#000000", "#121216", "#F5F5F7", "#FF8A00", { autoGuard: true }), "dark");
    expect([fine.inkPrimary, fine.ctaBg, fine.selectedAccentBar]).toEqual(["#F5F5F7", "#FF8A00", "#FF8A00"]);
    // A nudged ink keeps its hue (blue text on navy stays blue).
    const navy = deriveCustomPalette(mk("#0A1020", "#101A33", "#1A427A", "#1A427A", { autoGuard: true }), "dark");
    expect(Math.abs(rgbToOklch(navy.inkPrimary).H - rgbToOklch("#1A427A").H)).toBeLessThan(6);
  });

  test("Round 19b: nearestAlongHue probes the exact #000000 / #FFFFFF endpoints a 0.01 lightness walk can step past", () => {
    // #414141 sits at OKLCH L ≈ 0.3753, so the 0.01 walk tops out at L ≈ 0.9953 (#FDFDFD) and never lands
    // on pure white; a rule only #FFFFFF can meet (21:1 against black) must still be satisfied.
    const onlyWhite = (h: string) => contrastRatio(h, "#000000") >= 21;
    const onlyBlack = (h: string) => contrastRatio(h, "#FFFFFF") >= 21;
    for (const start of ["#414141", "#464646", "#494949", "#4C4C4C"]) {
      expect(nearestAlongHue(start, onlyWhite), start).toBe("#FFFFFF");
      expect(nearestAlongHue(start, onlyBlack), start).toBe("#000000");
    }
    // Truly impossible rules still return null (no fabricated color).
    expect(nearestAlongHue("#414141", () => false)).toBeNull();
  });

  test("Round 19b: auto-guard reaches an exact #000000 / #FFFFFF endpoint even from a non-0.01-aligned lightness", () => {
    // A near-white accent (OKLCH L ≈ 0.9995) on pure white only becomes a valid CTA at the very
    // end of the walk; the probe guarantees the boundary endpoint is never skipped.
    for (const accent of ["#FEFEFE", "#FDFDFD", "#010101", "#020202"]) {
      for (const card of ["#FFFFFF", "#000000"]) {
        const p = deriveCustomPalette(mk(card, card, card === "#FFFFFF" ? "#000000" : "#FFFFFF", accent, { autoGuard: true }), "light");
        expect(contrastRatio(p.ctaInk, p.ctaBg), `${accent} on ${card}`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(p.ctaBg, p.card), `${accent} on ${card}`).toBeGreaterThanOrEqual(3.0);
        expect(contrastRatio(p.selectedAccentBar, p.optionSelectedBg)).toBeGreaterThanOrEqual(3.0);
      }
    }
    // Mid-gray card + mid-gray accent: only the black endpoint satisfies both ring rules — it must be found.
    const gray = deriveCustomPalette(mk("#767676", "#777777", "#000000", "#7A7A7A", { autoGuard: true }), "light");
    expect(contrastRatio(gray.ctaBg, gray.card)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(gray.ctaInk, gray.ctaBg)).toBeGreaterThanOrEqual(4.5);
  });

  test("Round 19 detail overrides (border / optionBg / optionSelectedBg / dockBg) are verbatim; null clears back to auto", () => {
    const base = mk("#000000", "#121216", "#F5F5F7", "#FF8A00");
    const auto = deriveCustomPalette(base, "dark");
    const over = deriveCustomPalette({ ...base, border: "#2B2B33", optionBg: "#1A1A20", optionSelectedBg: "#241F19", dockBg: "#141418" }, "dark");
    expect([over.border, over.optionBg, over.optionSelectedBg, over.dockBg]).toEqual(["#2B2B33", "#1A1A20", "#241F19", "#141418"]);
    for (const key of CUSTOM_ADV_KEYS) {
      const cleared = deriveCustomPalette({ ...base, border: "#2B2B33", optionBg: "#1A1A20", optionSelectedBg: "#241F19", dockBg: "#141418", [key]: null }, "dark");
      expect(cleared[key], key).toBe(auto[key]);
      for (const other of CUSTOM_ADV_KEYS.filter((k) => k !== key)) expect(cleared[other]).toBe(over[other]);
    }
    // Invalid override strings are ignored (auto), never written as CSS.
    const junk = deriveCustomPalette({ ...base, border: "red; background:url(x)" as string, dockBg: "#12345" }, "dark");
    expect(junk.border).toBe(auto.border);
    expect(junk.dockBg).toBe(auto.dockBg);
  });

  test("Round 19 store: independent light / dark, presetToCustomPalette copy, legacy flat Round 18 config migrates to defaults", () => {
    const store = sanitizeCustomStore({ light: mk("#FFFFFF", "#FFFFFF", "#000000", "#FF0000"), dark: mk("#000000", "#000000", "#86EFAC", "#22C55E") });
    expect(store.light.accent).toBe("#FF0000");
    expect(store.dark.text).toBe("#86EFAC");
    const light = deriveCustomPalette(store.light, "light");
    const dark = deriveCustomPalette(store.dark, "dark");
    expect(light.ctaBg).toBe("#FF0000");
    expect(dark.ctaBg).toBe("#22C55E");
    for (const legacy of [{ surfaceHex: "#4A6FA5", surfaceTint: 60, accentHex: "#144B3C" }, null, "x", 42, { light: "bad" }]) {
      expect(sanitizeCustomStore(legacy), JSON.stringify(legacy)).toEqual({
        light: { ...DEFAULT_CUSTOM_THEME.light, border: null, optionBg: null, optionSelectedBg: null, dockBg: null },
        dark: { ...DEFAULT_CUSTOM_THEME.dark, border: null, optionBg: null, optionSelectedBg: null, dockBg: null },
      });
    }
    // Partially broken polarity: bad fields fall back per field, 3-hex is normalized, autoGuard must be boolean.
    const part = sanitizeCustomStore({ dark: { canvas: "#abc", card: "nope", text: "86efac", accent: "#FF8A00", autoGuard: "yes", border: "#fff" } });
    expect(part.dark).toEqual({ canvas: "#AABBCC", card: "#121216", text: "#86EFAC", accent: "#FF8A00", autoGuard: false, border: "#FFFFFF", optionBg: null, optionSelectedBg: null, dockBg: null });
    for (const spec of COLOR_SCHEMES) {
      for (const mode of THEME_MODES) {
        const copy = presetToCustomPalette(spec.id, mode);
        expect(copy).toEqual({ canvas: spec[mode].canvas, card: spec[mode].card, text: spec[mode].inkPrimary, accent: spec[mode].ctaBg, autoGuard: false, border: null, optionBg: null, optionSelectedBg: null, dockBg: null });
        const p = deriveCustomPalette(copy, mode);
        expect([p.canvas, p.card, p.inkPrimary, p.ctaBg]).toEqual([spec[mode].canvas, spec[mode].card, spec[mode].inkPrimary, spec[mode].ctaBg]);
      }
    }
  });

  test("Round 19 strict hex: parseStrictHex accepts only #RGB / #RRGGBB (with or without #), rejecting any injection", () => {
    expect(parseStrictHex("ff8a00")).toBe("#FF8A00");
    expect(parseStrictHex("#abc")).toBe("#AABBCC");
    for (const bad of ["", "#", "12345", "1234567", "#GGGGGG", "red", "000000;background:red", "url(javascript:alert(1))", "<script>", "0x000000", null, 123456, "#00000\u0000"]) {
      expect(parseStrictHex(bad), JSON.stringify(bad)).toBeNull();
    }
    const blended = mixHex("#000000", "#FFFFFF", 0.5);
    expect(blended).toMatch(HEX_RE);
    expect(mixHex("#123456", "#ABCDEF", 0)).toBe("#123456");
    expect(mixHex("#123456", "#ABCDEF", 1)).toBe("#ABCDEF");
    expect(Object.keys(paletteToCssVars(deriveCustomPalette(DEFAULT_CUSTOM_THEME.light, "light")))).toEqual(PALETTE_CSS_VARS.map(([, v]) => v));
  });
});

describe("Kid Duckie 01 icon, favicon, and zero-noise discipline", () => {
  test("public/favicon.ico and 01-yellow-duckie 16/32 Light+Dark favicons are crisp and served with proper MIME", async () => {
    const app = createApp({
      publicDir: join(ROOT, "public"),
      allowedHosts: buildAllowedHosts(""),
      token: "t".repeat(43),
    });
    const icoRes = await app.fetch(new Request("http://127.0.0.1:4177/favicon.ico", { headers: { host: "127.0.0.1:4177" } }));
    expect(icoRes.status).toBe(200);
    expect(icoRes.headers.get("content-type")).toBe("image/x-icon");
    for (const rel of [
      "/icons/01-yellow-duckie-favicon-16-light.png",
      "/icons/01-yellow-duckie-favicon-16-dark.png",
      "/icons/01-yellow-duckie-favicon-32-light.png",
      "/icons/01-yellow-duckie-favicon-32-dark.png",
      "/icons/01-yellow-duckie-header-18-light.png",
      "/icons/01-yellow-duckie-header-18-dark.png",
    ]) {
      const res = await app.fetch(new Request(`http://127.0.0.1:4177${rel}`, { headers: { host: "127.0.0.1:4177" } }));
      expect(res.status, rel).toBe(200);
      expect(res.headers.get("content-type"), rel).toBe("image/png");
    }
  });

  test("index.html wires 01-yellow-duckie favicons, /manifest.webmanifest and /icons/icon-192.png with ?v=<ASSET_VERSION>, 18px header duckie, top-right Gear only, lower thumb-zone switcher + unified comment drawer, and removes legacy banner/第5 clutter", () => {
    const html = readFileSync(join(ROOT, "public/index.html"), "utf8");
    const cardView = readFileSync(join(ROOT, "src/client/card-view.ts"), "utf8");
    const orcaAdapter = readFileSync(join(ROOT, "src/server/orca-adapter.ts"), "utf8");
    expect(html).toContain(`<link rel="manifest" href="/manifest.webmanifest?${V}"`);
    expect(html).toContain(`data-favicon="light" href="/icons/01-yellow-duckie-favicon-16-light.png?${V}"`);
    expect(html).toContain(`data-favicon="dark" href="/icons/01-yellow-duckie-favicon-16-dark.png?${V}"`);
    expect(html).toContain(`data-favicon="light" href="/icons/01-yellow-duckie-favicon-32-light.png?${V}"`);
    expect(html).toContain(`data-favicon="dark" href="/icons/01-yellow-duckie-favicon-32-dark.png?${V}"`);
    expect(html).toContain(`<link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png?${V}"`);
    expect(html).toContain(`src="/icons/01-yellow-duckie-header-18-light.png?${V}"`);
    expect(html).toContain(`src="/icons/01-yellow-duckie-header-18-dark.png?${V}"`);
    expect(html).not.toContain("/favicon.svg");
    expect(html).toContain(`src="/skin-init.js?${V}"`);
    expect(html).toContain(`href="/styles.css?${V}"`);
    expect(html).toContain(`src="/dist/app.js?${V}"`);
    expect(html).toContain('data-testid="brand-mark-c1"');
    expect(html).toContain('aria-label="設定を開く"');
    expect(html).toContain('<meta name="theme-color" content="#080809" />');
    // Floating 4-button capsule dock ONLY: チャット · 辞書 · 分からん · コメント (switch + confirm live inside #card; 8s toast handles undo).
    const dock = /<footer class="dock" id="dock" data-testid="bottom-dock">([\s\S]*?)<\/footer>/.exec(html)![1]!;
    const ids = [...dock.matchAll(/<button[^>]*\sid="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(["dockChat", "openLexicon", "openClarify", "openNoteDock"]);
    for (const [testid, label] of [["dock-chat-btn", "チャット"], ["open-lexicon-btn", "辞書"], ["open-clarify-btn", "分からん"], ["dock-comment-btn", "コメント"]] as const) {
      expect(dock).toContain(`data-testid="${testid}"`);
      expect(dock).toContain(label);
    }
    for (const dead of ["dockConfirm", "dock-confirm-btn", "dockSwitcher", "dock-switcher", "cardPrev", "cardNext", "cardPos", "card-prev-btn", "dock-strip-bg", "dockUtils", "dockPrimary"]) {
      expect(html.includes(dead), `index.html still has ${dead}`).toBe(false);
    }
    const main = readFileSync(join(ROOT, "src/client/main.ts"), "utf8");
    for (const dead of ["dockConfirm", "cardPrev", "cardNext", "cardPos", "graphite", "ThemeStyleId", "styleGrid"]) {
      expect(main.includes(dead), `main.ts still has ${dead}`).toBe(false);
    }
    expect(cardView).toContain('btn.dataset.holdConfirm = "card";');
    expect(cardView).not.toContain("smoked-slate");
    // Settings: scheme grid (6 presets + Custom) + collapsible OKLCH customizer.
    expect(html).toContain('id="schemeGrid" role="radiogroup" aria-label="配色"');
    for (const id of [...PRESET_SCHEME_IDS, "custom"]) {
      expect(html).toContain(`data-scheme-opt="${id}" data-testid="scheme-opt-${id}"`);
    }
    for (const name of ["Smoke", "Sage", "Cobalt", "Sand", "Plum", "Ink", "Custom"]) expect(html).toContain(`<span class="st-style-name">${name}</span>`);
    for (const id of ["smoke", "sage", "cobalt", "sand", "plum", "ink", "custom"]) expect(html).toContain(`data-scheme-opt="${id}" data-testid="scheme-opt-${id}"`);
    expect(html).toContain('<span class="st-label" data-i18n="settings.colorScheme">配色</span>');
    expect(html).toContain('<span class="st-meta" id="settingsPresetMeta">06 Ink · DARK</span>');
    const appCode = clientSource();
    expect(appCode).toContain("`Custom · ${modeLabel}`");
    for (const dir of ["public", "src"]) {
      for (const file of walkFiles(join(ROOT, dir))) {
        if (!/\.(ts|js|css|html|json|webmanifest)$/.test(file)) continue;
        const text = readFileSync(file, "utf8");
        for (const poetic of ["翡翠", "北欧藍", "銀塩", "夜霞", "スモーク", "カスタム"]) expect(text.includes(poetic), `${file} contains ${poetic}`).toBe(false);
        expect(/data-scheme="(smoked|celadon|nordic)"|st-sw-(smoked|celadon|nordic)\b/.test(text), `${file} old scheme selector`).toBe(false);
      }
    }
    expect(html).toContain('id="customSchemePanel" data-testid="custom-scheme-panel"');
    // Round 19 4-color Custom: 4 direct color rows (picker + editable hex), auto-guard switch, detail overrides, copy / reset.
    for (const [key, title] of [["canvas", "背景（キャンバス）"], ["card", "カード"], ["text", "文字"], ["accent", "アクセント"]] as const) {
      const K = key[0]!.toUpperCase() + key.slice(1);
      expect(html).toContain(`<label class="cs-label" for="custom${K}Hex" data-i18n="settings.${key}">${title}</label>`);
      expect(html).toContain(`<input type="color" id="custom${K}Color" data-testid="custom-${key}-color"`);
      expect(html).toMatch(new RegExp(`<input type="text" class="cs-hexin" id="custom${K}Hex" data-testid="custom-${key}-hex" data-custom-hex="${key}" value="#[0-9A-F]{6}" maxlength="7" inputmode="text" spellcheck="false" autocomplete="off"`));
    }
    expect(html).toContain('id="customContrastBadge" data-testid="custom-contrast-badge"');
    expect(html).toContain('id="customGuardToggle" data-testid="custom-guard-toggle" role="switch" aria-checked="false"');
    expect(html).toContain('<details class="cs-adv" id="customAdvDetails" data-testid="custom-adv-details">');
    expect(html).toContain("詳細パーツ（枠線・選択肢・ドック）");
    expect(html).toContain('id="customAdvCount"');
    for (const key of CUSTOM_ADV_KEYS) {
      expect(html).toContain(`data-adv-color="${key}" data-testid="adv-${key}-color"`);
      expect(html).toContain(`data-adv-hex="${key}" data-testid="adv-${key}-hex"`);
      expect(html).toMatch(new RegExp(`data-adv-clear="${key}" data-testid="adv-${key}-clear"[^>]*hidden disabled>×</button>`));
    }
    expect(html).toContain('<select class="cs-copy" id="customCopyPreset" data-testid="custom-copy-preset" aria-label="既存案からコピー" data-i18n-aria="settings.copyPreset">');
    for (const name of ["既存案からコピー…", "Smoke", "Sage", "Cobalt", "Sand", "Plum", "Ink"]) expect(html).toContain(`">${name}</option>`);
    expect(html).toContain('id="customSchemeReset" data-testid="custom-scheme-reset"');
    for (const dead of ["customSurfaceTint", "data-surface-chip", "data-accent-chip", "cs-range"]) expect(html.includes(dead), dead).toBe(false);
    expect(html).toContain('data-mode-opt="light" data-testid="mode-opt-light"');
    expect(html).toContain('data-mode-opt="dark" data-testid="mode-opt-dark"');
    expect(html).toContain("ライト");
    expect(html).toContain("ダーク");
    expect(html).toContain('<span class="st-meta" data-i18n="settings.presetsPlusCustom">6 案 + Custom</span>');
    expect(html).not.toContain("data-style-opt");
    expect(html).toContain('id="fsNavRow"');
    expect(html).not.toContain("openCommentHeader");
    expect(html).not.toContain("noteBackdrop");
    expect(html).not.toContain("第5");
    expect(orcaAdapter).not.toContain("第5");
    expect(cardView).not.toContain('card-note-btn');
    expect(cardView).not.toContain('+ひとこと');
    expect(html).not.toContain("COMBO");
    expect(html).not.toContain("SWIPE<b>DECK</b>");
  });

  test("no SANDBOX chrome: the app boots LIVE with no mode badge, run-mode switch, LIVE confirm or SANDBOX demo button", () => {
    const html = readFileSync(join(ROOT, "public/index.html"), "utf8");
    const css = readFileSync(join(ROOT, "public/styles.css"), "utf8");
    const main = readFileSync(join(ROOT, "src/client/main.ts"), "utf8");
    const state = readFileSync(join(ROOT, "src/client/state.ts"), "utf8");
    expect(html).toContain('<div id="app" class="app" data-mode="live">');
    for (const id of ["modeBadge", "mode-badge", "runModeSeg", "runModeSandbox", "runModeLive", "runmode-", "liveBackdrop", "liveConfirm", "live-confirm", "qzSandbox", "qz-sandbox", "動作モード"]) {
      expect(html.includes(id), `index.html still has ${id}`).toBe(false);
      expect(main.includes(id), `main.ts still has ${id}`).toBe(false);
    }
    for (const cls of [".mode-badge", ".live-confirm", ".lc-actions"]) expect(css.includes(cls), `styles.css still has ${cls}`).toBe(false);
    expect(html.toUpperCase()).not.toContain("SANDBOX");
    expect(main).not.toMatch(/SANDBOX/);
    expect(main).toContain("void load();");
    expect(main).not.toContain('load("sandbox")');
    expect(state).toContain('mode: RunMode = "live";');
  });

  test("top-right header: monochrome refresh icon button sits left of the settings gear", () => {
    const html = readFileSync(join(ROOT, "public/index.html"), "utf8");
    const css = readFileSync(join(ROOT, "public/styles.css"), "utf8");
    const main = readFileSync(join(ROOT, "src/client/main.ts"), "utf8");
    const right = html.slice(html.indexOf('<div class="top-right">'), html.indexOf("</header>"));
    expect(right).toContain('id="refreshQueue"');
    expect(right).toContain('data-testid="refresh-queue-btn"');
    expect(right).toContain('aria-label="最新の判断待ちを再取得"');
    expect(right.indexOf('id="refreshQueue"')).toBeLessThan(right.indexOf('id="openSettings"'));
    const btn = right.slice(right.indexOf('id="refreshQueue"'), right.indexOf("</button>"));
    expect(btn).toContain('stroke="currentColor"');
    expect(btn).toContain('stroke-width="1.9"');
    expect(btn).not.toMatch(/signal-red|#D93830|[\u21BB\u27F3\u{1F504}]/u);
    expect(html).not.toContain("openCommentHeader");
    expect(html).not.toContain("modeBadge");
    expect(css).toMatch(/#refreshQueue\.is-spinning svg \{ animation: spin/);
    expect(css).toContain("@keyframes spin");
    expect(main).toContain('$("refreshQueue").addEventListener("click"');
    expect(main).toContain("if (loading) {");
  });

  test("ZERO raw Unicode U+2699 gear glyphs anywhere in src/ or public/", () => {
    const files = [...walkFiles(join(ROOT, "src")), ...walkFiles(join(ROOT, "public"))];
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      expect(content.includes("\u2699"), `Found U+2699 in ${file}`).toBe(false);
    }
  });

  test("bot rail 3 states: amber dot for needs-you, orbiting arc for in-progress, nothing for idle", () => {
    const css = readFileSync(join(ROOT, "public/styles.css"), "utf8");
    const main = clientSource();
    const dot = (led: string) => css.match(new RegExp(`\\.led\\[data-led="${led}"\\] \\.dot \\{([^}]*)\\}`))?.[1]?.trim();
    expect(dot("needs-you")).toBe("background: var(--needs-you-orange);");
    expect(css).toMatch(/\.led\[data-led="in-progress"\] \.dot,\s*\.led\[data-led="idle"\] \.dot \{ display: none; \}/);
    expect(dot("paused")).toContain("background: var(--well);");
    expect(css).toContain("--needs-you-orange: #E06D10;");
    expect(css).toMatch(/html\[data-mode="dark"\] \{\s*--needs-you-orange: #F28C28;\s*--orbit-stroke: #E0E0E0;\s*--orbit-track: rgba\(255, 255, 255, 0\.14\);/);
    expect(css).toContain("animation: orbit-spin 2.4s linear infinite;");
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.led \.orbit-arc-rot \{ animation: none; \}/);
    // A bot can work in parallel with a pending question. Paused bots never spin.
    // Item #374 Proposal B: orthogonal self solid arc + worker satellite dots via resolveBotMotion().
    expect(main).toContain("const motion = resolveBotMotion(bot);");
    expect(main).toContain('if (motion.kind === "self") face.appendChild(orbitArc());');
    expect(main).toContain('else if (motion.kind === "worker") face.appendChild(workerOrbitSvg());');
    expect(main).toContain('else if (motion.kind === "both") face.appendChild(bothOrbitSvg());');
    expect(main).toContain('svg.setAttribute("viewBox", "0 0 28 28");');
    expect(main).toContain('arc.setAttribute("stroke-dasharray", "23 53");');
    expect(main).toContain('const led = n > 0 ? "needs-you" : bot.paused ? "paused" : (working || bot.inProgress > 0) ? "in-progress" : "idle";');
  });

  test("ZERO banned pink/salmon/brick background washes in public/styles.css", () => {
    const css = readFileSync(join(ROOT, "public/styles.css"), "utf8").toUpperCase();
    for (const banned of ["#FCEEEB", "#F6E6E2", "#2B1B18", "#2D1C1A", "#FFF0EC", "#FFE7E1", "#FFEEF2", "#36202C", "#3A2530"]) {
      expect(css.includes(banned), `Found banned fill ${banned} in styles.css`).toBe(false);
    }
  });
});

// Helper to run the generated public/skin-init.js in an isolated VM with mock browser globals
function runSkinInit(opts: { storage?: Record<string, string>; search?: string; attrs?: Record<string, string> } = {}) {
  const store = new Map<string, string>(Object.entries(opts.storage ?? {}));
  const attrs = new Map<string, string>(Object.entries(opts.attrs ?? {}));
  const classes = new Set<string>();
  const inline = new Map<string, string>();
  const meta = { content: "" };
  const events: string[] = [];
  const rootEl = {
    style: {
      colorScheme: "",
      setProperty: (k: string, v: string) => void inline.set(k, v),
      removeProperty: (k: string) => void inline.delete(k),
    },
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
    },
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    removeAttribute: (k: string) => void attrs.delete(k),
  };
  const win: Record<string, unknown> = {
    location: { search: opts.search ?? "" },
    localStorage: {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
    },
    setTimeout: () => 0,
    dispatchEvent: (e: { type: string }) => {
      events.push(e.type);
      return true;
    },
  };
  const sandbox = {
    window: win,
    document: {
      documentElement: rootEl,
      querySelector: (sel: string) =>
        sel === 'meta[name="theme-color"]' ? { setAttribute: (_k: string, v: string) => void (meta.content = v) } : null,
    },
    URLSearchParams,
    CustomEvent: class {
      constructor(public type: string, public init?: unknown) {}
    },
  };
  const code = readFileSync(join(ROOT, "public/skin-init.js"), "utf8");
  runInNewContext(code, sandbox);
  type Prefs = typeof DEFAULT_PREFS;
  const api = win.swipedeckPrefs as {
    key: string;
    legacyKey: string;
    schemes: string[];
    presets: string[];
    modes: string[];
    densities: string[];
    fontScales: string[];
    get: () => Prefs;
    set: (p: Record<string, unknown>, o?: { animate?: boolean }) => Prefs;
    resolvePalette: (p?: Partial<Prefs>) => PaletteTokens;
    canvasColor: (scheme: string, mode: string, custom?: Partial<Prefs["custom"]>) => string;
    // set() accepts per-polarity partial patches.
    set_?: never;
  };
  return { api, store, attrs, meta, inline, classes, events, rootEl };
}

describe("skin-init.js (generated from src/client/skin-init.ts), legacy migration, SW content-hash upgrade safety, PWA manifest/icons & sequence confirmModeFor", () => {
  test("lite is opt-in, persists across palette changes and rejects non-boolean storage", () => {
    const { api, store, attrs } = runSkinInit({ storage: { [PREFS_STORAGE_KEY]: '{"lite":"true"}' } });
    expect(attrs.get("data-lite")).toBe("false");
    api.set({ lite: true });
    api.set({ mode: "light" });
    const restored = runSkinInit({ storage: Object.fromEntries(store) });
    expect(restored.attrs.get("data-lite")).toBe("true");
    restored.api.set({ lite: false });
    expect(restored.attrs.get("data-lite")).toBe("false");
    expect(restored.api.get().mode).toBe("light");
  });

  test("is bundled from src/client/skin-init.ts (IIFE) and its lists + defaults match src/shared/themes.ts 100%", () => {
    const src = readFileSync(join(ROOT, "src/client/skin-init.ts"), "utf8");
    const build = readFileSync(join(ROOT, "scripts/build.ts"), "utf8");
    expect(src).toContain('from "../shared/themes"');
    expect(build).toContain('"src/client/skin-init.ts"');
    expect(build).toContain('format: "iife"');
    const { api, attrs, meta, inline } = runSkinInit();
    expect(api.key).toBe(PREFS_STORAGE_KEY);
    expect(api.legacyKey).toBe("swipedeck.skin");
    expect(api.schemes).toEqual([...SCHEME_IDS]);
    expect(api.presets).toEqual([...PRESET_SCHEME_IDS]);
    expect(api.modes).toEqual([...THEME_MODES]);
    expect(api.densities).toEqual([...DENSITY_MODES]);
    expect(api.fontScales).toEqual([...FONT_SCALES]);
    expect(api.get()).toEqual(DEFAULT_PREFS);
    expect(attrs.get("data-scheme")).toBe("ink");
    expect(attrs.get("data-mode")).toBe("dark");
    expect(attrs.get("data-density")).toBe("standard");
    expect(attrs.get("data-font-scale")).toBe("md");
    expect(attrs.has("data-style")).toBe(false);
    expect(meta.content).toBe("#080809");
    expect(inline.size).toBe(0);
    for (const spec of COLOR_SCHEMES) {
      expect(api.canvasColor(spec.id, "light")).toBe(spec.light.canvas);
      expect(api.canvasColor(spec.id, "dark")).toBe(spec.dark.canvas);
      expect(api.resolvePalette({ scheme: spec.id, mode: "dark" })).toEqual(spec.dark);
    }
    expect(api.canvasColor("custom", "light", DEFAULT_CUSTOM_THEME)).toBe("#F2F2F4");
    expect(api.canvasColor("custom", "dark", DEFAULT_CUSTOM_THEME)).toBe("#000000");
  });

  test("migrates legacy { style } prefs and legacy swipedeck.skin into the new shape with safe fallbacks", () => {
    const styleCases: Array<[string, string]> = [
      ["braun-tactile", "smoke"],
      ["graphite-editorial", "smoke"],
      ["smoked-slate", "smoke"],
      ["studio-terminal", "smoke"],
      ["darkroom-silver", "sand"],
      ["garbage", "ink"],
    ];
    for (const [style, scheme] of styleCases) {
      const { api, store, attrs } = runSkinInit({
        storage: { [PREFS_STORAGE_KEY]: JSON.stringify({ style, mode: "dark", density: "relaxed", sound: false }) },
        attrs: { "data-style": style },
      });
      const expected = { ...DEFAULT_PREFS, scheme, mode: "dark", density: "relaxed", sound: false };
      expect(api.get(), style).toEqual(expected as typeof DEFAULT_PREFS);
      expect(attrs.get("data-scheme")).toBe(scheme);
      expect(attrs.has("data-style"), "legacy data-style removed").toBe(false);
      expect(JSON.parse(store.get(PREFS_STORAGE_KEY)!)).toEqual(expected);
    }

    const skinCases: Array<[string, string, string]> = [
      ["darkroom", "sand", "dark"],
      ["yoruneko", "sand", "dark"],
      ["ringisho", "smoke", "light"],
      ["ringi", "smoke", "light"],
      ["mochi", "smoke", "light"],
      ["soda", "smoke", "light"],
      ["instrument", "smoke", "dark"],
      ["smoked-capsule", "smoke", "dark"],
      ["unknown-corrupt-skin", DEFAULT_PREFS.scheme, DEFAULT_PREFS.mode],
    ];
    for (const [legacy, scheme, mode] of skinCases) {
      const { api, store, attrs } = runSkinInit({ storage: { "swipedeck.skin": legacy } });
      const expected = { ...DEFAULT_PREFS, scheme, mode };
      expect(api.get(), legacy).toEqual(expected as typeof DEFAULT_PREFS);
      expect(attrs.get("data-scheme")).toBe(scheme);
      expect(attrs.get("data-mode")).toBe(mode);
      expect(JSON.parse(store.get(PREFS_STORAGE_KEY)!)).toEqual(expected);
    }

    // Round 18c: Round 18 ids (smoked / celadon / nordic) in swipedeck.v2.prefs migrate in place, keeping every other pref.
    for (const [oldId, newId] of [["smoked", "smoke"], ["celadon", "sage"], ["nordic", "cobalt"]] as const) {
      const prior = { scheme: oldId, mode: "dark", density: "relaxed", sound: false, custom: { surfaceHex: "#4A6FA5", surfaceTint: 60, accentHex: "#144B3C" }, customEdited: true };
      const { api, store, attrs } = runSkinInit({ storage: { [PREFS_STORAGE_KEY]: JSON.stringify(prior) } });
      // Round 19: the flat Round 18 custom config migrates to the { light, dark } defaults; mode / density / sound kept.
      const expected = { ...prior, scheme: newId, fontScale: "md", custom: sanitizeCustomStore(null), customEdited: { light: false, dark: false } };
      expect(api.get(), oldId).toEqual(expected as typeof DEFAULT_PREFS);
      expect(attrs.get("data-scheme")).toBe(newId);
      expect(JSON.parse(store.get(PREFS_STORAGE_KEY)!)).toEqual(expected);
      expect(runSkinInit({ search: `?scheme=${oldId}` }).api.get().scheme).toBe(newId);
    }

    // Corrupted JSON in swipedeck.v2.prefs safely falls back to defaults
    expect(runSkinInit({ storage: { [PREFS_STORAGE_KEY]: "{not-json" } }).api.get()).toEqual(DEFAULT_PREFS);
    // Existing swipedeck.v2.prefs takes precedence over legacy swipedeck.skin
    const existing = runSkinInit({
      storage: {
        "swipedeck.skin": "darkroom",
        [PREFS_STORAGE_KEY]: JSON.stringify({ scheme: "plum", mode: "light", density: "relaxed", sound: false, custom: { surfaceHex: "#112233", surfaceTint: 250, accentHex: "zzz" }, customEdited: true }),
      },
    });
    expect(existing.api.get()).toEqual({ scheme: "plum", mode: "light", density: "relaxed", fontScale: "md", sound: false, custom: sanitizeCustomStore(null), customEdited: { light: false, dark: false } });
    expect(JSON.parse(existing.store.get(PREFS_STORAGE_KEY)!).custom).toEqual(sanitizeCustomStore(null));

    // Round 18 flat custom while Custom was active: still Custom, now painted from the Round 19 defaults (no crash).
    const flat = runSkinInit({ storage: { [PREFS_STORAGE_KEY]: JSON.stringify({ scheme: "custom", mode: "dark", density: "relaxed", sound: true, custom: { surfaceHex: "#4A6FA5", surfaceTint: 60, accentHex: "#144B3C" }, customEdited: true }) } });
    expect(flat.api.get()).toMatchObject({ scheme: "custom", mode: "dark", density: "relaxed", fontScale: "md", sound: true });
    expect(flat.inline.get("--canvas")).toBe("#000000");
    expect(flat.inline.get("--cta-bg")).toBe("#FF8A00");
    expect(flat.attrs.get("data-surface")).toBe("dark");

    // A Round 19 store (omitting fontScale) stays backward-compatible and normalizes fontScale to "md".
    const r19 = {
      scheme: "custom",
      mode: "light",
      density: "standard",
      sound: true,
      custom: {
        light: { canvas: "#FFFFFF", card: "#FFFFFF", text: "#000000", accent: "#FF0000", autoGuard: false, border: "#DDDDDD", optionBg: null, optionSelectedBg: null, dockBg: null },
        dark: { canvas: "#000000", card: "#000000", text: "#86EFAC", accent: "#22C55E", autoGuard: true, border: null, optionBg: null, optionSelectedBg: null, dockBg: "#020402" },
      },
      customEdited: { light: true, dark: true },
    };
    const kept = runSkinInit({ storage: { [PREFS_STORAGE_KEY]: JSON.stringify(r19) } });
    expect(kept.api.get()).toEqual({ ...r19, fontScale: "md" } as never);
    expect(kept.attrs.get("data-font-scale")).toBe("md");
    expect(kept.inline.get("--border")).toBe("#DDDDDD");
    expect(kept.attrs.get("data-surface")).toBe("light");
  });

  test("fontScale: helpers, normalization fallback, strict ?fontScale= URL param, persistence, and density orthogonality", () => {
    for (const s of FONT_SCALES) {
      expect(isFontScale(s)).toBe(true);
      expect(normalizeFontScale(s)).toBe(s);
      expect(parseFontScaleParam(s)).toBe(s);
    }
    for (const bad of [null, undefined, "", "xxs", "xxl", "large", "MD", 2, {}]) {
      expect(isFontScale(bad)).toBe(false);
      expect(normalizeFontScale(bad)).toBe("md");
      expect(parseFontScaleParam(typeof bad === "string" ? bad : null)).toBeNull();
    }

    // Stored JSON omitting fontScale or holding invalid fontScale falls back to "md" while keeping density.
    const omitted = runSkinInit({ storage: { [PREFS_STORAGE_KEY]: JSON.stringify({ scheme: "sage", mode: "dark", density: "relaxed", sound: false }) } });
    expect(omitted.api.get()).toMatchObject({ scheme: "sage", mode: "dark", density: "relaxed", fontScale: "md" });
    expect(omitted.attrs.get("data-font-scale")).toBe("md");

    const invalidStored = runSkinInit({ storage: { [PREFS_STORAGE_KEY]: JSON.stringify({ scheme: "sage", mode: "dark", density: "relaxed", fontScale: "giant" }) } });
    expect(invalidStored.api.get()).toMatchObject({ density: "relaxed", fontScale: "md" });
    expect(invalidStored.attrs.get("data-font-scale")).toBe("md");

    // Valid ?fontScale= overrides stored pref synchronously before first paint.
    for (const scale of FONT_SCALES) {
      const q = runSkinInit({
        storage: { [PREFS_STORAGE_KEY]: JSON.stringify({ scheme: "smoke", mode: "dark", density: "relaxed", fontScale: "sm" }) },
        search: `?fontScale=${scale}`,
      });
      expect(q.api.get()).toMatchObject({ density: "relaxed", fontScale: scale });
      expect(q.attrs.get("data-font-scale")).toBe(scale);
    }

    // Invalid ?fontScale= is strictly ignored and preserves stored fontScale.
    const ignored = runSkinInit({
      storage: { [PREFS_STORAGE_KEY]: JSON.stringify({ scheme: "smoke", mode: "light", density: "standard", fontScale: "lg" }) },
      search: "?fontScale=bogus",
    });
    expect(ignored.api.get().fontScale).toBe("lg");
    expect(ignored.attrs.get("data-font-scale")).toBe("lg");

    // set({ fontScale }) updates DOM + storage and keeps density unchanged.
    const live = runSkinInit();
    live.api.set({ density: "relaxed", fontScale: "xl" }, { animate: false });
    expect(live.attrs.get("data-density")).toBe("relaxed");
    expect(live.attrs.get("data-font-scale")).toBe("xl");
    expect(JSON.parse(live.store.get(PREFS_STORAGE_KEY)!)).toMatchObject({ density: "relaxed", fontScale: "xl" });
    live.api.set({ fontScale: "xs" }, { animate: false });
    expect(live.api.get()).toMatchObject({ density: "relaxed", fontScale: "xs" });
    expect(live.attrs.get("data-density")).toBe("relaxed");
    expect(live.attrs.get("data-font-scale")).toBe("xs");
    expect(JSON.parse(live.store.get(PREFS_STORAGE_KEY)!)).toMatchObject({ density: "relaxed", fontScale: "xs" });
    live.api.set({ fontScale: "sm" }, { animate: false });
    expect(live.api.get()).toMatchObject({ density: "relaxed", fontScale: "sm" });
    expect(live.attrs.get("data-density")).toBe("relaxed");
    expect(live.attrs.get("data-font-scale")).toBe("sm");
  });

  test("URL query overrides: ?scheme= ?mode= ?density=, strict custom ?canvas= ?card= ?text= ?accent= ?guard= ?border= ?opt= ?optsel= ?dock=, legacy ?style= / ?skin=", () => {
    const q = runSkinInit({ search: "?scheme=custom&mode=dark&canvas=000000&card=121216&text=F5F5F7&accent=FF8A00&guard=0&border=2b2b33&opt=%231A1A20&optsel=241F19&dock=fff" });
    const want = { canvas: "#000000", card: "#121216", text: "#F5F5F7", accent: "#FF8A00", autoGuard: false, border: "#2B2B33", optionBg: "#1A1A20", optionSelectedBg: "#241F19", dockBg: "#FFFFFF" };
    expect(q.api.get()).toMatchObject({ scheme: "custom", mode: "dark", custom: { dark: want }, customEdited: { dark: true, light: false } });
    // Only the active polarity is touched.
    expect(q.api.get().custom.light).toEqual(sanitizeCustomStore(null).light);
    expect(q.attrs.get("data-scheme")).toBe("custom");
    const derived = deriveCustomPalette(want, "dark");
    expect(Object.fromEntries(q.inline)).toEqual(paletteToCssVars(derived));
    expect(q.inline.size).toBe(27);
    expect(q.meta.content).toBe("#000000");
    expect(q.inline.get("--canvas")).toBe("#000000");
    expect(q.inline.get("--cta-bg")).toBe("#FF8A00");

    // Custom params without ?scheme= switch to custom (on the ?mode= polarity); ?scheme= wins when given.
    expect(runSkinInit({ search: "?mode=light&accent=%23144B3C" }).api.get()).toMatchObject({ scheme: "custom", custom: { light: { accent: "#144B3C", canvas: "#F2F2F4" } }, customEdited: { light: true } });
    expect(runSkinInit({ search: "?mode=dark&guard=1" }).api.get()).toMatchObject({ scheme: "custom", custom: { dark: { autoGuard: true } } });
    expect(runSkinInit({ search: "?scheme=cobalt&mode=light&accent=144B3C" }).api.get()).toMatchObject({ scheme: "cobalt", custom: { light: { accent: "#144B3C" } } });
    expect(runSkinInit({ search: "?scheme=sage&mode=dark&density=relaxed" }).api.get()).toMatchObject({ scheme: "sage", mode: "dark", density: "relaxed" });
    expect(runSkinInit({ search: "?style=darkroom-silver" }).api.get().scheme).toBe("sand");
    expect(runSkinInit({ search: "?style=graphite-editorial&mode=dark" }).api.get()).toMatchObject({ scheme: "smoke", mode: "dark" });
    expect(runSkinInit({ search: "?skin=yoruneko" }).api.get()).toMatchObject({ scheme: "sand", mode: "dark" });
    expect(runSkinInit({ search: "?scheme=bogus&mode=sepia" }).api.get()).toMatchObject({ scheme: "ink", mode: "dark" });

    // XSS / CSS injection: every invalid hex param is ignored and never reaches an inline style.
    const evil = [
      "canvas=000000;background:url(javascript:alert(1))",
      "card=%3Cscript%3Ealert(1)%3C/script%3E",
      "text=red",
      "accent=12345",
      "border=expression(alert(1))",
      "opt=%23GGGGGG",
      "optsel=0000000",
      "dock=%22%3E%3Csvg%20onload=alert(1)%3E",
      "guard=maybe",
    ];
    const x = runSkinInit({ search: `?scheme=custom&mode=dark&${evil.join("&")}` });
    expect(x.api.get().custom).toEqual(sanitizeCustomStore(null));
    expect(x.api.get().customEdited).toEqual({ light: false, dark: false });
    for (const v of x.inline.values()) expect(v).toMatch(HEX_RE);
    expect([...x.inline.values()].join(" ")).not.toMatch(/[<>;()"]|script|url|expression/i);
    // Invalid params alone never flip the scheme to custom.
    expect(runSkinInit({ search: "?canvas=nothex&accent=zzz" }).api.get().scheme).toBe("ink");
    // A valid param mixed with junk applies only the valid one.
    expect(runSkinInit({ search: "?canvas=junk&card=fff" }).api.get().custom.light).toMatchObject({ canvas: "#F2F2F4", card: "#FFFFFF" });
  });

  test("set(): custom writes 27 inline vars synchronously per polarity; a preset clears them; { animate: false } skips the transition", () => {
    const { api, inline, attrs, classes, store, events, meta } = runSkinInit();
    const mine = { canvas: "#FFFFFF", card: "#FFFFFF", text: "#000000", accent: "#FF0000", autoGuard: false };
    api.set({ scheme: "custom", mode: "light", custom: { light: mine }, customEdited: { light: true } }, { animate: false });
    expect(classes.has("skin-switching")).toBe(false);
    expect(inline.size).toBe(27);
    expect(inline.get("--cta-bg")).toBe("#FF0000");
    expect(inline.get("--canvas")).toBe("#FFFFFF");
    expect(meta.content).toBe("#FFFFFF");
    expect(attrs.get("data-scheme")).toBe("custom");
    expect(attrs.get("data-surface")).toBe("light");
    expect(JSON.parse(store.get(PREFS_STORAGE_KEY)!).custom.light).toEqual({ ...mine, border: null, optionBg: null, optionSelectedBg: null, dockBg: null });
    expect(JSON.parse(store.get(PREFS_STORAGE_KEY)!).customEdited).toEqual({ light: true, dark: false });
    expect(events).toEqual(["swipedeck:prefs", "swipedeck:skin"]);

    // A partial patch merges into the saved polarity; overrides set and clear.
    api.set({ custom: { light: { border: "#CCCCCC" } } }, { animate: false });
    expect(api.get().custom.light).toMatchObject({ ...mine, border: "#CCCCCC" });
    expect(inline.get("--border")).toBe("#CCCCCC");
    api.set({ custom: { light: { border: null } } }, { animate: false });
    expect(api.get().custom.light.border).toBeNull();
    expect(inline.get("--border")).toBe(deriveCustomPalette(mine, "light").border);

    // Dark is independent: switching polarity paints custom.dark; light stays untouched.
    api.set({ mode: "dark" });
    expect(inline.get("--canvas")).toBe("#000000");
    expect(attrs.get("data-surface")).toBe("dark");
    expect(api.get().custom.light.accent).toBe("#FF0000");
    api.set({ custom: { dark: { accent: "#86EFAC" } }, customEdited: { dark: true } }, { animate: false });
    expect(inline.get("--cta-bg")).toBe("#86EFAC");
    expect(api.get().custom.light.accent).toBe("#FF0000");

    api.set({ scheme: "sand", mode: "dark" });
    expect(classes.has("skin-switching")).toBe(true);
    expect(inline.size).toBe(0);
    expect(attrs.has("data-surface")).toBe(false);
    expect(attrs.get("data-scheme")).toBe("sand");
    expect(meta.content).toBe(COLOR_SCHEMES[3]!.dark.canvas);
    // Custom colors survive the trip to a preset and back.
    api.set({ scheme: "custom", mode: "light" });
    expect(api.get().custom.light.accent).toBe("#FF0000");
    expect(api.get().custom.dark.accent).toBe("#86EFAC");
    expect(inline.size).toBe(27);
    // Invalid colors pushed through set() never reach the DOM.
    api.set({ custom: { light: { canvas: "url(x)" } } }, { animate: false });
    expect(inline.get("--canvas")).toBe("#FFFFFF");
  });

  test("public/index.html ?v=<ASSET_VERSION> asset URLs match public/sw.js precache + reload + network-first rules", async () => {
    const html = readFileSync(join(ROOT, "public/index.html"), "utf8");
    const sw = readFileSync(join(ROOT, "public/sw.js"), "utf8");
    expect(sw).toContain(`const CACHE = "swipedeck-${ASSET_VERSION}"`);
    for (const asset of [
      `/manifest.webmanifest?${V}`,
      `/icons/01-yellow-duckie-favicon-16-light.png?${V}`,
      `/icons/01-yellow-duckie-favicon-16-dark.png?${V}`,
      `/icons/01-yellow-duckie-favicon-32-light.png?${V}`,
      `/icons/01-yellow-duckie-favicon-32-dark.png?${V}`,
      `/icons/01-yellow-duckie-header-18-light.png?${V}`,
      `/icons/01-yellow-duckie-header-18-dark.png?${V}`,
      `/icons/apple-touch-icon.png?${V}`,
      `/skin-init.js?${V}`,
      `/styles.css?${V}`,
      `/dist/app.js?${V}`,
    ]) {
      expect(html).toContain(asset);
      expect(sw).toContain(`"${asset}"`);
    }
    expect(sw).toContain(`"/favicon.ico?${V}"`);
    expect(sw).toContain(`"/icons/apple-touch-icon.png?${V}"`);
    expect(sw).toContain(`"/icons/icon-192.png?${V}"`);
    expect(sw).toContain(`"/icons/icon-maskable-192.png?${V}"`);
    expect(sw).toContain(`"/icons/icon-512.png?${V}"`);
    expect(sw).toContain(`"/icons/icon-maskable-512.png?${V}"`);
    expect(sw).toContain('cache: "reload"');
    expect(sw).toContain('cache: "no-cache"');
    expect(sw).toContain("NETWORK_FIRST_PATHS");
    for (const p of ['"/"', '"/index.html"', '"/dist/app.js"', '"/styles.css"', '"/skin-init.js"']) {
      expect(sw).toContain(p);
    }

    // Server serves all ?v=<ASSET_VERSION> static URLs with 200 OK
    const app = createApp({
      publicDir: join(ROOT, "public"),
      allowedHosts: buildAllowedHosts(""),
      token: "t".repeat(43),
    });
    for (const path of [
      `/manifest.webmanifest?${V}`,
      `/favicon.ico?${V}`,
      `/icons/01-yellow-duckie-favicon-16-light.png?${V}`,
      `/icons/01-yellow-duckie-favicon-16-dark.png?${V}`,
      `/icons/01-yellow-duckie-favicon-32-light.png?${V}`,
      `/icons/01-yellow-duckie-favicon-32-dark.png?${V}`,
      `/icons/01-yellow-duckie-header-18-light.png?${V}`,
      `/icons/01-yellow-duckie-header-18-dark.png?${V}`,
      `/icons/apple-touch-icon.png?${V}`,
      `/icons/icon-192.png?${V}`,
      `/icons/icon-512.png?${V}`,
      `/icons/icon-maskable-192.png?${V}`,
      `/icons/icon-maskable-512.png?${V}`,
      `/skin-init.js?${V}`,
      `/styles.css?${V}`,
      `/dist/app.js?${V}`,
    ]) {
      const r = await app.fetch(new Request(`http://127.0.0.1:4177${path}`, { headers: { host: "127.0.0.1:4177" } }));
      expect(r.status, path).toBe(200);
    }
  });

  test("public/manifest.webmanifest and Kid Duckie 01 PNG icons (192 & 512) meet paper-ground/safe-zone/palette invariants", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "public/manifest.webmanifest"), "utf8")) as {
      name: string;
      short_name: string;
      description: string;
      background_color: string;
      theme_color: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose: string }>;
    };
    expect(manifest.name).toBe("SwipeDeck");
    expect(manifest.short_name).toBe("SwipeDeck");
    expect(manifest.description).toBe("AI エージェントの質問をまとめて、スマホや PC から回答");
    expect(manifest.background_color).toBe("#080809");
    expect(manifest.theme_color).toBe("#080809");
    expect(manifest.icons).toEqual([
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ]);

    function decodeFilter0RgbaPng(buf: Buffer) {
      expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      const idatParts: Buffer[] = [];
      const chunkTypes: string[] = [];
      let off = 8;
      while (off < buf.length) {
        const len = buf.readUInt32BE(off);
        const type = buf.toString("ascii", off + 4, off + 8);
        chunkTypes.push(type);
        if (type === "IDAT") idatParts.push(buf.subarray(off + 8, off + 8 + len));
        off += 12 + len;
      }
      expect([...new Set(chunkTypes)].join(",")).toBe("IHDR,IDAT,IEND");
      const raw = inflateSync(Buffer.concat(idatParts));
      const rgba = new Uint8Array(width * height * 4);
      const stride = width * 4 + 1;
      for (let y = 0; y < height; y++) {
        expect(raw[y * stride]).toBe(0);
        rgba.set(raw.subarray(y * stride + 1, y * stride + 1 + width * 4), y * width * 4);
      }
      return { width, height, rgba };
    }

    const fresh192 = renderIcon(192);
    const freshMask192 = renderMaskableIcon(192);
    const disk192 = readFileSync(join(ROOT, "public/icons/icon-192.png"));
    const disk512 = readFileSync(join(ROOT, "public/icons/icon-512.png"));
    const diskMask192 = readFileSync(join(ROOT, "public/icons/icon-maskable-192.png"));
    const diskMask512 = readFileSync(join(ROOT, "public/icons/icon-maskable-512.png"));
    expect(disk192.equals(fresh192)).toBe(true);
    expect(diskMask192.equals(freshMask192)).toBe(true);

    // 1) Transparent "any" icons: 100% alpha=0 outer ~10% margin, crisp Kid Duckie 01 palette
    for (const [label, buf, expectedSize] of [
      ["icon-192.png", disk192, 192],
      ["icon-512.png", disk512, 512],
    ] as const) {
      const { width, height, rgba } = decodeFilter0RgbaPng(buf);
      expect(width, label).toBe(expectedSize);
      expect(height, label).toBe(expectedSize);

      const total = width * height;
      const borderBand = Math.floor(width * 0.09);
      let yellowCount = 0;
      let orangeCount = 0;
      let outlineCount = 0;

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          const r = rgba[i]!;
          const g = rgba[i + 1]!;
          const b = rgba[i + 2]!;
          const a = rgba[i + 3]!;
          if (x < borderBand || x >= width - borderBand || y < borderBand || y >= height - borderBand) {
            expect(a, `${label} margin pixel (${x},${y}) alpha must be 0`).toBe(0);
          }
          if (a === 0) continue;
          expect(a, `${label} crisp pixel alpha`).toBe(255);
          if (r === 0xff && g === 0xe0 && b === 0x42) yellowCount++;
          else if (r === 0xff && g === 0x6f && b === 0x2c) orangeCount++;
          else if (r === 0x24 && g === 0x16 && b === 0x0f) outlineCount++;
        }
      }

      expect(yellowCount / total, `${label} yellow body area`).toBeGreaterThan(0.12);
      expect(orangeCount / total, `${label} orange beak/feet area`).toBeGreaterThan(0.01);
      expect(outlineCount / total, `${label} dark outline area`).toBeGreaterThan(0.08);
    }

    // 2) Opaque "maskable" icons (home screen): full-bleed #F4F1EA warm paper + <80% W3C safe circle
    for (const [label, buf, expectedSize] of [
      ["icon-maskable-192.png", diskMask192, 192],
      ["icon-maskable-512.png", diskMask512, 512],
    ] as const) {
      const { width, height, rgba } = decodeFilter0RgbaPng(buf);
      expect(width, label).toBe(expectedSize);
      expect(height, label).toBe(expectedSize);

      const total = width * height;
      const borderBand = Math.floor(width * 0.1);
      const cx = width / 2;
      const cy = height / 2;
      let maxRadius = 0;
      let yellowCount = 0;
      let orangeCount = 0;

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          const r = rgba[i]!;
          const g = rgba[i + 1]!;
          const b = rgba[i + 2]!;
          const a = rgba[i + 3]!;
          expect(a, `${label} pixel (${x},${y}) must be opaque`).toBe(255);
          const isPaper = r === 0xf4 && g === 0xf1 && b === 0xea;
          if (x < borderBand || x >= width - borderBand || y < borderBand || y >= height - borderBand) {
            expect(isPaper, `${label} margin pixel (${x},${y}) must be #F4F1EA paper`).toBe(true);
          }
          if (!isPaper) {
            for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
              const dist = Math.hypot(x + dx - cx, y + dy - cy);
              if (dist > maxRadius) maxRadius = dist;
            }
          }
          if (r === 0xff && g === 0xe0 && b === 0x42) yellowCount++;
          if (r === 0xff && g === 0x6f && b === 0x2c) orangeCount++;
        }
      }

      const maxRadiusPct = (maxRadius / (width / 2)) * 100;
      expect(maxRadiusPct, `${label} maskable safe-zone radius=${maxRadiusPct.toFixed(2)}%`).toBeLessThan(80);
      expect(yellowCount / total, `${label} yellow body area`).toBeGreaterThan(0.06);
      expect(orangeCount / total, `${label} orange beak/feet area`).toBeGreaterThan(0.005);
    }
  });

  test("confirmModeFor routes final sequence step with earlier irreversible pick to review-hold", () => {
    const seq = structuredClone(buildSandboxDeck().find((c) => c.id === "sandbox:design-103")!);
    // Make step 0 right choice irreversible while step 1 right choice is reversible
    seq.questions[0]!.choices.right!.plain = { reversible: "no", why: "公開済みタグは消せない" };
    seq.choices.right = seq.questions[0]!.choices.right;
    const ui = newCardUi();
    // On step 0 (not final), confirming only advances to step 1
    expect(confirmModeFor(seq, ui)).toBe("next");
    // Record step 0 irreversible pick and move to final step 1
    ui.picks[0] = { q: 0, dir: "right" };
    ui.step = 1;
    expect(confirmModeFor(seq, ui)).toBe("review-hold");
  });
});

describe("Round 17: bot rail 3 states (amber dot / monochrome orbiting arc / dot-free idle)", () => {
  const css = readFileSync(join(ROOT, "public/styles.css"), "utf8");
  const main = readFileSync(join(ROOT, "src/client/rail.ts"), "utf8");
  const block = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    return at < 0 ? null : css.slice(at, css.indexOf("}", at) + 1);
  };
  test("--needs-you-orange / --orbit-* tokens: Light on :root, Dark on html[data-mode=dark] (all 5 Dark presets + custom)", () => {
    const root = /:root \{([\s\S]*?)\n\}/.exec(css)![1]!;
    expect(root).toContain("--needs-you-orange: #E06D10;");
    expect(root).toContain("--orbit-stroke: #383838;");
    expect(root).toContain("--orbit-track: rgba(0, 0, 0, 0.10);");
    const dark = block('html[data-mode="dark"]')!;
    expect(dark).toContain("--needs-you-orange: #F28C28;");
    expect(dark).toContain("--orbit-stroke: #E0E0E0;");
    expect(dark).toContain("--orbit-track: rgba(255, 255, 255, 0.14);");
    // No preset block overrides them, so every Light preset keeps #E06D10 and every Dark preset #F28C28.
    expect(css.match(/--needs-you-orange:/g)).toHaveLength(2);
    expect(css.match(/--orbit-stroke:/g)).toHaveLength(2);
    for (const id of PRESET_SCHEME_IDS) expect(css).not.toMatch(new RegExp(`html\\[data-scheme="${id}"\\]\\[data-mode="dark"\\] \\{[^}]*--needs-you-orange`));
  });
  test("dots: needs-you is amber (never Signal Red), in-progress + idle have no dot, paused keeps its ring", () => {
    expect(css).toContain('.led[data-led="needs-you"] .dot { background: var(--needs-you-orange); }');
    expect(css).toContain('.led[data-led="in-progress"] .dot, .led[data-led="idle"] .dot { display: none; }');
    expect(css).toContain('.led[data-led="paused"] .dot { background: var(--well); box-shadow: 0 0 0 1.5px var(--well), inset 0 0 0 1.5px var(--border-strong); }');
    expect(css).not.toMatch(/\.led[^{]*\{[^}]*signal-red/);
  });
  test("orbiting arc: 27px absolute SVG, 2.4s spin, stopped under prefers-reduced-motion, never clipped", () => {
    expect(css).toContain(".led, .led-face { overflow: visible; }");
    expect(css).toContain(".led .orbit-arc { position: absolute; left: -3px; top: -3px; width: 27px; height: 27px; pointer-events: none; display: block; }");
    expect(css).toContain(".led .orbit-arc-rot { transform-origin: 14px 14px; animation: orbit-spin 2.4s linear infinite; }");
    expect(css).toContain("@keyframes orbit-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }");
    expect(css).toContain("@media (prefers-reduced-motion: reduce) { .led .orbit-arc-rot { animation: none; } }");
  });
  test("rail.ts keeps the data-led mapping and builds .orbit-arc with createElementNS only (zero innerHTML)", () => {
    expect(main).toContain('const led = n > 0 ? "needs-you" : bot.paused ? "paused" : (working || bot.inProgress > 0) ? "in-progress" : "idle";');
    expect(main).toContain('if (motion.kind === "self") face.appendChild(orbitArc());');
    expect(main).toContain('else if (motion.kind === "worker") face.appendChild(workerOrbitSvg());');
    expect(main).toContain('else if (motion.kind === "both") face.appendChild(bothOrbitSvg());');
    expect(main).not.toContain("innerHTML");
    const fn = main.slice(main.indexOf("function orbitArc()"), main.indexOf("function updateRailFade()"));
    expect(fn).toContain('document.createElementNS(NS, "svg")');
    expect(fn).toContain('svg.setAttribute("viewBox", "0 0 28 28")');
    expect(fn).toContain('arc.setAttribute("stroke-dasharray", "23 53")');
    expect(fn).toContain('"var(--orbit-track)", "1.35"');
    expect(fn).toContain('"var(--orbit-stroke)", "1.9"');
    expect(fn).not.toContain("innerHTML");
    expect(fn).toContain('const NS = "http://www.w3.org/2000/svg";');
  });
});
