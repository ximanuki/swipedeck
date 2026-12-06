// SWIPEDECK color engine: exact WCAG 2.1 contrast + Björn Ottosson OKLab/OKLCH (both directions),
// sRGB gamut clamping that preserves L and H, and the custom-scheme palette derivation.
// Pure functions, zero DOM dependencies (shared by the client bundle, skin-init and tests).

export type ThemeMode = "light" | "dark";

export interface PaletteTokens {
  mode: ThemeMode;
  canvas: string;
  card: string;
  cardBack1: string;
  cardBack2: string;
  well: string;
  optionBg: string;
  optionSelectedBg: string;
  border: string;
  borderStrong: string;
  selectedAccentBar: string;
  inkPrimary: string;
  inkSecondary: string;
  inkMuted: string;
  tagNeutralBg: string;
  tagNeutralInk: string;
  tagSoftBg: string;
  tagSoftInk: string;
  ctaBg: string;
  ctaInk: string;
  dockBg: string;
  dockBtnBg: string;
  dockBtnInk: string;
  sheetBg: string;
  sheetWellBg: string;
  signalRed: string;
  ctaSignalRed: string;
  optionSignalRed: string;
}

export type PaletteColorKey = Exclude<keyof PaletteTokens, "mode">;

/** Every color token and its CSS custom property, in a fixed order (27 entries). */
export const PALETTE_CSS_VARS: ReadonlyArray<readonly [PaletteColorKey, string]> = [
  ["canvas", "--canvas"],
  ["card", "--card"],
  ["cardBack1", "--card-back-1"],
  ["cardBack2", "--card-back-2"],
  ["well", "--well"],
  ["optionBg", "--option-bg"],
  ["optionSelectedBg", "--option-selected-bg"],
  ["border", "--border"],
  ["borderStrong", "--border-strong"],
  ["selectedAccentBar", "--selected-accent-bar"],
  ["inkPrimary", "--ink-primary"],
  ["inkSecondary", "--ink-secondary"],
  ["inkMuted", "--ink-muted"],
  ["tagNeutralBg", "--tag-neutral-bg"],
  ["tagNeutralInk", "--tag-neutral-ink"],
  ["tagSoftBg", "--tag-soft-bg"],
  ["tagSoftInk", "--tag-soft-ink"],
  ["ctaBg", "--cta-bg"],
  ["ctaInk", "--cta-ink"],
  ["dockBg", "--dock-bg"],
  ["dockBtnBg", "--dock-btn-bg"],
  ["dockBtnInk", "--dock-btn-ink"],
  ["sheetBg", "--sheet-bg"],
  ["sheetWellBg", "--sheet-well-bg"],
  ["signalRed", "--signal-red"],
  ["ctaSignalRed", "--cta-signal-red"],
  ["optionSignalRed", "--option-signal-red"],
] as const;

export const SIGNAL_RED_LIGHT = "#D93626";
export const SIGNAL_RED_DARK = "#EE4B3C";
export const SIGNAL_RED_DARK_LIFTED = "#F55C4C";
export const CTA_SIGNAL_RED_CANDIDATES = ["#D93626", "#B81D13", "#EE4B3C", "#FF6B5B"] as const;

// ---------------------------------------------------------------------------
// WCAG 2.1
// ---------------------------------------------------------------------------
export type RGB = [number, number, number];

export function parseHex(hex: string): RGB {
  const clean = hex.replace("#", "").trim();
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  return [
    parseInt(full.slice(0, 2), 16) / 255,
    parseInt(full.slice(2, 4), 16) / 255,
    parseInt(full.slice(4, 6), 16) / 255,
  ];
}

/** "#abc", "abc", "#AABBCC", "aabbcc" -> "#AABBCC"; anything else -> fallback (itself normalized). */
function strictHex(raw: unknown): string | null {
  const s = typeof raw === "string" ? raw.trim().replace(/^#/, "") : "";
  if (/^[0-9a-fA-F]{6}$/.test(s)) return `#${s.toUpperCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(s)) return `#${s.split("").map((c) => c + c).join("").toUpperCase()}`;
  return null;
}

/** "#abc", "abc", "#AABBCC", "aabbcc" -> "#AABBCC"; anything else -> fallback (normalized, else #808080). */
export function normalizeHex(raw: string, fallback: string): string {
  return strictHex(raw) ?? strictHex(fallback) ?? "#808080";
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

export function relativeLuminance(rgb: RGB): number {
  const [r, g, b] = rgb.map(srgbToLinear) as RGB;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(parseHex(fgHex));
  const l2 = relativeLuminance(parseHex(bgHex));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function wcagGrade(ratio: number): "AAA" | "AA" | "AA-L" | "FAIL" {
  if (ratio >= 7.0) return "AAA";
  if (ratio >= 4.5) return "AA";
  if (ratio >= 3.0) return "AA-L";
  return "FAIL";
}

// ---------------------------------------------------------------------------
// OKLab / OKLCH (Björn Ottosson)
// ---------------------------------------------------------------------------
export function rgbToOklch(hex: string): { L: number; C: number; H: number } {
  const [r, g, b] = parseHex(hex).map(srgbToLinear) as RGB;
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const b_ = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  const C = Math.sqrt(a * a + b_ * b_);
  const H = C < 0.0015 ? 0 : ((Math.atan2(b_, a) * 180) / Math.PI + 360) % 360;
  return { L, C, H };
}

/** OKLCH -> linear sRGB (may be out of gamut). */
function oklchToLinear(L: number, C: number, H: number): RGB {
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function inGamut(rgb: RGB): boolean {
  const eps = 1e-6;
  return rgb.every((c) => c >= -eps && c <= 1 + eps);
}

function toHexByte(c: number): string {
  const v = Math.round(Math.min(1, Math.max(0, linearToSrgb(Math.min(1, Math.max(0, c))))) * 255);
  return v.toString(16).padStart(2, "0").toUpperCase();
}

/** OKLCH -> "#RRGGBB". Out-of-gamut colors keep their exact L and H; chroma is binary-searched down into sRGB. */
export function oklchToHex(L: number, C: number, H: number): string {
  const l = Math.min(1, Math.max(0, Number.isFinite(L) ? L : 0));
  let c = Math.max(0, Number.isFinite(C) ? C : 0);
  const h = Number.isFinite(H) ? ((H % 360) + 360) % 360 : 0;
  let rgb = oklchToLinear(l, c, h);
  if (!inGamut(rgb)) {
    let lo = 0;
    let hi = c;
    for (let i = 0; i < 28; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToLinear(l, mid, h))) lo = mid;
      else hi = mid;
    }
    c = lo;
    rgb = oklchToLinear(l, c, h);
  }
  return `#${toHexByte(rgb[0])}${toHexByte(rgb[1])}${toHexByte(rgb[2])}`;
}

// ---------------------------------------------------------------------------
// Round 19 4-color custom palette: four user colors (canvas / card / text / accent) per polarity,
// applied VERBATIM by default; supporting tokens are derived from the actual card luminance.
// An opt-in auto-guard nudges only the inks / CTA / selection ring along their own hues.
// ---------------------------------------------------------------------------
export const CUSTOM_ADV_KEYS = ["border", "optionBg", "optionSelectedBg", "dockBg"] as const;
export type CustomAdvKey = (typeof CUSTOM_ADV_KEYS)[number];

export interface CustomModePalette {
  canvas: string; // #RRGGBB — 背景（キャンバス）
  card: string; // #RRGGBB — カード面
  text: string; // #RRGGBB — 文字色
  accent: string; // #RRGGBB — アクセント（選択枠・確定・バッジ）
  autoGuard: boolean; // default false: the chosen colors render verbatim
  border?: string | null; // optional detail override — 枠線
  optionBg?: string | null; // optional detail override — 選択肢面
  optionSelectedBg?: string | null; // optional detail override — 選択中面
  dockBg?: string | null; // optional detail override — 下部ドック
}

export interface CustomThemeStore {
  light: CustomModePalette;
  dark: CustomModePalette;
}

export const DEFAULT_CUSTOM_THEME: Readonly<CustomThemeStore> = {
  light: { canvas: "#F2F2F4", card: "#FFFFFF", text: "#111113", accent: "#1A427A", autoGuard: false },
  dark: { canvas: "#000000", card: "#121216", text: "#F5F5F7", accent: "#FF8A00", autoGuard: false },
};

/** Strict validator: "#abc" / "abc" / "#AABBCC" / "aabbcc" -> "#AABBCC"; anything else -> null. */
export function parseStrictHex(raw: unknown): string | null {
  return strictHex(raw);
}

function cloneMode(p: CustomModePalette): CustomModePalette {
  const out: CustomModePalette = { canvas: p.canvas, card: p.card, text: p.text, accent: p.accent, autoGuard: p.autoGuard };
  for (const k of CUSTOM_ADV_KEYS) out[k] = p[k] ?? null;
  return out;
}

export function cloneCustomStore(s: CustomThemeStore): CustomThemeStore {
  return { light: cloneMode(s.light), dark: cloneMode(s.dark) };
}

/** Validates one polarity; invalid / missing colors fall back to `base`, overrides to null (auto). */
export function sanitizeModePalette(raw: unknown, base: CustomModePalette): CustomModePalette {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: CustomModePalette = {
    canvas: strictHex(r.canvas) ?? normalizeHex(base.canvas, "#808080"),
    card: strictHex(r.card) ?? normalizeHex(base.card, "#808080"),
    text: strictHex(r.text) ?? normalizeHex(base.text, "#111113"),
    accent: strictHex(r.accent) ?? normalizeHex(base.accent, "#1A427A"),
    autoGuard: typeof r.autoGuard === "boolean" ? r.autoGuard : base.autoGuard === true,
  };
  for (const k of CUSTOM_ADV_KEYS) out[k] = has(r, k) ? strictHex(r[k]) : (strictHex(base[k]) ?? null);
  return out;
}

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Any stored custom value -> a valid { light, dark } store. Legacy Round 18 flat
 * { surfaceHex, surfaceTint, accentHex } (or junk) migrates to the defaults.
 */
export function sanitizeCustomStore(raw: unknown, base: CustomThemeStore = DEFAULT_CUSTOM_THEME): CustomThemeStore {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    light: sanitizeModePalette(r.light, base.light),
    dark: sanitizeModePalette(r.dark, base.dark),
  };
}

/** Walks OKLCH L (keeping C and H) in `dir` until `ok` holds; falls back to pure black / white. */
function walkUntil(
  base: { L: number; C: number; H: number },
  dir: 1 | -1,
  ok: (hex: string) => boolean,
): string {
  let L = base.L;
  let hex = oklchToHex(L, base.C, base.H);
  for (let i = 0; i < 120 && !ok(hex); i++) {
    L = Math.min(1, Math.max(0, L + dir * 0.01));
    hex = oklchToHex(L, base.C, base.H);
    if (L <= 0 || L >= 1) break;
  }
  if (!ok(hex)) hex = oklchToHex(dir < 0 ? 0 : 1, 0, 0);
  return hex;
}

function minContrast(fg: string, bgs: string[]): number {
  return Math.min(...bgs.map((bg) => contrastRatio(fg, bg)));
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function toOklab(hex: string): [number, number, number] {
  const { L, C, H } = rgbToOklch(hex);
  const h = (H * Math.PI) / 180;
  return [L, C * Math.cos(h), C * Math.sin(h)];
}

/** OKLab mix: t = 0 -> a, t = 1 -> b (hue-faithful, perceptually even). */
export function mixHex(a: string, b: string, t: number): string {
  const k = clamp(t, 0, 1);
  const A = toOklab(a);
  const B = toOklab(b);
  const L = A[0] + (B[0] - A[0]) * k;
  const x = A[1] + (B[1] - A[1]) * k;
  const y = A[2] + (B[2] - A[2]) * k;
  const C = Math.sqrt(x * x + y * y);
  const H = C < 1e-6 ? 0 : ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  return oklchToHex(L, C, H);
}

/** Shifts OKLCH lightness by dL, keeping hue / chroma (gamut-clamped). */
function shiftL(hex: string, dL: number): string {
  const { L, C, H } = rgbToOklch(hex);
  return oklchToHex(clamp(L + dL, 0, 1), C, H);
}

export const CARD_DARK_LUMINANCE = 0.22;
export const CUSTOM_INK_DARK = "#111113";
export const CUSTOM_INK_LIGHT = "#FAFAFA";
export const CUSTOM_SIGNAL_REDS = ["#D93626", "#B81D13", "#EE4B3C", "#FF6B5B", "#FF5247"] as const;

export function isDarkSurface(hex: string): boolean {
  return relativeLuminance(parseHex(normalizeHex(hex, "#808080"))) < CARD_DARK_LUMINANCE;
}

function betterInk(bg: string): string {
  return contrastRatio(CUSTOM_INK_DARK, bg) >= contrastRatio(CUSTOM_INK_LIGHT, bg) ? CUSTOM_INK_DARK : CUSTOM_INK_LIGHT;
}

/** Best-contrast red that clears 3:1 on every surface (preference order kept); else the strongest red. */
function pickSignalRed(bgs: string[], order: readonly string[]): string {
  const hit = order.find((c) => minContrast(c, bgs) >= 3.0);
  if (hit) return hit;
  let best = order[0]!;
  for (const c of order) if (minContrast(c, bgs) > minContrast(best, bgs)) best = c;
  return best;
}

/** Nearest OKLCH-L of `accent` (exported for tests)'s hue that holds `ok`, searching both directions outward. */
export function nearestAlongHue(accent: string, ok: (hex: string) => boolean): string | null {
  const base = rgbToOklch(accent);
  if (ok(accent)) return accent;
  for (let step = 1; step <= 100; step++) {
    for (const dir of [-1, 1]) {
      const L = base.L + dir * step * 0.01;
      if (L < 0 || L > 1) continue;
      const hex = oklchToHex(L, base.C, base.H);
      if (ok(hex)) return hex;
    }
  }
  // Lightness steps are 0.01 from a non-aligned start, so the exact extremes can be skipped: probe them.
  for (const end of ["#000000", "#FFFFFF"]) if (ok(end)) return end;
  return null;
}

/**
 * Auto-guard walk along the ink's own hue: preferred direction first, then the other; when no
 * lightness on that hue reaches `min` (a mid-gray card), the higher-contrast extreme wins.
 */
function guardWalk(hex: string, dir: 1 | -1, bgs: string[], min: number): string {
  if (minContrast(hex, bgs) >= min) return hex;
  const ok = (h: string) => minContrast(h, bgs) >= min;
  for (const d of [dir, (dir * -1) as 1 | -1]) {
    const walked = walkUntil(rgbToOklch(hex), d, ok);
    if (ok(walked)) return walked;
  }
  return minContrast("#000000", bgs) >= minContrast("#FFFFFF", bgs) ? "#000000" : "#FFFFFF";
}

export function deriveCustomPalette(cfgRaw: CustomModePalette, mode: ThemeMode): PaletteTokens {
  const cfg = sanitizeModePalette(cfgRaw, DEFAULT_CUSTOM_THEME[mode]);
  const { canvas, card, accent } = cfg;
  const cardIsDark = isDarkSurface(card);
  const sgn: 1 | -1 = cardIsDark ? 1 : -1; // "away from the card's own lightness extreme"
  const cardL = rgbToOklch(card).L;

  // Stacked rear deck: card -> canvas; identical surfaces get a lightness offset so the silhouette stays visible.
  const sameSurface = contrastRatio(card, canvas) < 1.15;
  const stepOff = (min: number) => walkUntil(rgbToOklch(card), sgn, (hex) => contrastRatio(hex, card) >= min);
  const cardBack1 = sameSurface ? stepOff(1.1) : mixHex(card, canvas, 0.3);
  const cardBack2 = sameSurface ? stepOff(1.2) : mixHex(card, canvas, 0.55);
  // Recessed well: darker on a light card; on a dark card darker unless already near black (then lighter).
  const well = cardIsDark ? shiftL(card, cardL < 0.16 ? 0.035 : -0.03) : shiftL(card, -0.035);

  // --- inks -----------------------------------------------------------------
  let inkPrimary = cfg.text;
  if (cfg.autoGuard) {
    inkPrimary = guardWalk(inkPrimary, sgn, [card], 7.0);
  }

  const optionBg = cfg.optionBg ?? shiftL(card, cardIsDark ? 0.035 : -0.025);
  const optionSelectedBg = cfg.optionSelectedBg ?? mixHex(card, accent, 0.09);
  const dockBg = cfg.dockBg ?? (sameSurface ? card : mixHex(card, canvas, 0.25));
  const border = cfg.border ?? mixHex(card, inkPrimary, 0.16);
  const borderStrong = mixHex(card, inkPrimary, 0.3);

  let inkSecondary = mixHex(inkPrimary, card, 0.24);
  let inkMuted = mixHex(inkPrimary, card, 0.4);
  if (cfg.autoGuard) {
    const textBgs = [card, well, optionBg, optionSelectedBg];
    inkSecondary = guardWalk(inkSecondary, sgn, textBgs, 4.5);
    inkMuted = guardWalk(inkMuted, sgn, textBgs, 4.5);
  }

  const tagNeutralBg = mixHex(card, inkPrimary, 0.12);
  const tagSoftBg = well;

  // --- CTA + selection ring ------------------------------------------------
  let ctaBg = accent;
  let ctaInk = betterInk(ctaBg);
  if (cfg.autoGuard) {
    const ok = (hex: string) => {
      const ink = betterInk(hex);
      return contrastRatio(ink, hex) >= 4.5 && contrastRatio(hex, card) >= 3.0;
    };
    ctaBg = nearestAlongHue(accent, ok) ?? ctaBg;
    ctaInk = betterInk(ctaBg);
  }
  let selectedAccentBar = accent;
  if (cfg.autoGuard && contrastRatio(selectedAccentBar, optionSelectedBg) < 3.0) {
    selectedAccentBar = nearestAlongHue(accent, (hex) => contrastRatio(hex, optionSelectedBg) >= 3.0) ?? selectedAccentBar;
  }

  // --- Signal Red (irreversible dot, hold sweep) ------------------------------
  const redOrder = cardIsDark
    ? ["#EE4B3C", "#FF6B5B", "#FF5247", "#D93626", "#B81D13"]
    : ["#D93626", "#B81D13", "#EE4B3C", "#FF5247", "#FF6B5B"];
  const signalRed = pickSignalRed([card, well], redOrder);
  const optionSignalRed = pickSignalRed([optionBg, optionSelectedBg, tagSoftBg], redOrder);
  // On the CTA key: the strongest stock red >= 3:1, else the CTA ink (a pure-red key keeps its dot visible).
  let ctaSignalRed = ctaInk;
  let best = 0;
  for (const c of CUSTOM_SIGNAL_REDS) {
    const r = contrastRatio(c, ctaBg);
    if (r >= 3.0 && r > best) {
      best = r;
      ctaSignalRed = c;
    }
  }

  return {
    mode,
    canvas,
    card,
    cardBack1,
    cardBack2,
    well,
    optionBg,
    optionSelectedBg,
    border,
    borderStrong,
    selectedAccentBar,
    inkPrimary,
    inkSecondary,
    inkMuted,
    tagNeutralBg,
    tagNeutralInk: inkPrimary,
    tagSoftBg,
    tagSoftInk: inkSecondary,
    ctaBg,
    ctaInk,
    dockBg,
    dockBtnBg: well,
    dockBtnInk: inkPrimary,
    sheetBg: card,
    sheetWellBg: well,
    signalRed,
    ctaSignalRed,
    optionSignalRed,
  };
}

export function paletteToCssVars(p: PaletteTokens): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, cssVar] of PALETTE_CSS_VARS) out[cssVar] = p[key];
  return out;
}
