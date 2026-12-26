// SWIPEDECK skin bootstrap — bundled by scripts/build.ts into public/skin-init.js (IIFE, loaded
// synchronously in <head>) so the very first paint already wears the chosen color scheme, polarity
// and density. Single source of truth: every list and color comes from ../shared/themes.
//
// Precedence: URL query (?scheme= ?mode= ?density= ?fontScale=, custom ?canvas= ?card= ?text= ?accent= ?guard=
//   ?border= ?opt= ?optsel= ?dock= (strict hex only), legacy ?style= ?skin=)
//   > localStorage("swipedeck.v2.prefs") (new shape, or migrated legacy { style })
//   > migrated legacy localStorage("swipedeck.skin") > defaults.

import { findSurface, SURFACE_KEY } from "./surfaces";
import {
  cloneCustomStore,
  DEFAULT_CUSTOM_THEME,
  DEFAULT_PREFS,
  FONT_SCALES,
  isDarkSurface,
  DENSITY_MODES,
  LEGACY_SKIN_KEY,
  LEGACY_SKIN_MAP,
  LEGACY_STYLE_TO_SCHEME,
  normalizeFontScale,
  PALETTE_CSS_VARS,
  parseFontScaleParam,
  PREFS_STORAGE_KEY,
  PRESET_SCHEME_IDS,
  SCHEME_ID_ALIASES,
  SCHEME_IDS,
  THEME_MODES,
  paletteToCssVars,
  parseStrictHex,
  resolvePalette,
  sanitizeCustomStore,
  type ColorSchemeId,
  type CustomModePalette,
  type CustomThemeStore,
  type DensityMode,
  type FontScale,
  type PaletteTokens,
  type ThemeMode,
  type ThemePrefs,
} from "../shared/themes";

/** set() accepts a partial custom store: each polarity patch merges into the saved one. */
export type PrefsPatch = Omit<Partial<ThemePrefs>, "custom" | "customEdited"> & {
  custom?: { light?: Partial<CustomModePalette>; dark?: Partial<CustomModePalette> };
  customEdited?: { light?: boolean; dark?: boolean };
};

export interface SwipedeckPrefsApi {
  key: string;
  legacyKey: string;
  schemes: ColorSchemeId[];
  presets: string[];
  modes: ThemeMode[];
  densities: DensityMode[];
  fontScales: FontScale[];
  get: () => ThemePrefs;
  standard: () => Pick<ThemePrefs, "scheme" | "mode">;
  set: (partial: PrefsPatch, opts?: { animate?: boolean }) => ThemePrefs;
  resolvePalette: (prefs?: Partial<ThemePrefs>) => PaletteTokens;
  canvasColor: (scheme: ColorSchemeId, mode: ThemeMode, custom?: Partial<CustomThemeStore>) => string;
}

declare global {
  interface Window {
    swipedeckPrefs?: SwipedeckPrefsApi;
  }
}

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function normScheme(v: unknown): ColorSchemeId {
  if (typeof v !== "string") return DEFAULT_PREFS.scheme;
  if ((SCHEME_IDS as readonly string[]).includes(v)) return v as ColorSchemeId;
  return has(SCHEME_ID_ALIASES, v) ? SCHEME_ID_ALIASES[v]! : DEFAULT_PREFS.scheme;
}
function normMode(v: unknown): ThemeMode {
  return typeof v === "string" && (THEME_MODES as readonly string[]).includes(v) ? (v as ThemeMode) : DEFAULT_PREFS.mode;
}
function normDensity(v: unknown): DensityMode {
  return typeof v === "string" && (DENSITY_MODES as readonly string[]).includes(v) ? (v as DensityMode) : DEFAULT_PREFS.density;
}
function legacyStyleScheme(v: unknown): ColorSchemeId {
  return typeof v === "string" && has(LEGACY_STYLE_TO_SCHEME, v) ? LEGACY_STYLE_TO_SCHEME[v]! : DEFAULT_PREFS.scheme;
}

function normEdited(v: unknown): { light: boolean; dark: boolean } {
  // Legacy Round 18 boolean flags described the old flat colors, which are not migrated: start fresh.
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return { light: o.light === true, dark: o.dark === true };
}

function normalize(p: Partial<ThemePrefs> & { style?: unknown }): ThemePrefs {
  const scheme = p.scheme !== undefined ? normScheme(p.scheme) : p.style !== undefined ? legacyStyleScheme(p.style) : DEFAULT_PREFS.scheme;
  return {
    scheme,
    mode: normMode(p.mode),
    density: normDensity(p.density),
    ...(p.lite === true ? { lite: true } : {}),
    fontScale: normalizeFontScale(p.fontScale, DEFAULT_PREFS.fontScale),
    sound: typeof p.sound === "boolean" ? p.sound : DEFAULT_PREFS.sound,
    custom: sanitizeCustomStore(p.custom, DEFAULT_CUSTOM_THEME),
    customEdited: normEdited(p.customEdited),
  };
}

function save(prefs: ThemePrefs): void {
  try {
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* private mode: prefs still apply for this session */
  }
}

function readStored(): ThemePrefs | null {
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      const prefs = normalize(parsed as Partial<ThemePrefs>);
      // Rewrite a legacy { style } record, a Round 18 scheme id (smoked / celadon / nordic), or a
      // Round 18 flat custom { surfaceHex, surfaceTint, accentHex }, once.
      const storedScheme = (parsed as { scheme?: unknown }).scheme;
      const storedCustom = (parsed as { custom?: unknown }).custom;
      const flatCustom = !!storedCustom && typeof storedCustom === "object" && !has(storedCustom, "light") && !has(storedCustom, "dark");
      if (!has(parsed, "scheme") || flatCustom || (typeof storedScheme === "string" && has(SCHEME_ID_ALIASES, storedScheme))) save(prefs);
      return prefs;
    }
  } catch {
    return null;
  }
  try {
    const legacy = window.localStorage.getItem(LEGACY_SKIN_KEY);
    if (legacy) {
      const mapped = has(LEGACY_SKIN_MAP, legacy) ? LEGACY_SKIN_MAP[legacy]! : null;
      const migrated = normalize({ scheme: mapped?.scheme, mode: mapped?.mode });
      save(migrated);
      return migrated;
    }
  } catch {
    return null;
  }
  return null;
}

function initialPrefs(): ThemePrefs {
  const base = snapshot(stored);
  try {
    const sp = new URLSearchParams(window.location.search);
    // Review links are opt-in and never replace a user's saved theme.
    let choice = sp.get("theme") ?? sp.get("design");
    if (!choice && !sp.has("scheme") && !sp.has("style") && !sp.has("skin") && !sp.has("mode")) {
      try { choice = window.localStorage.getItem(SURFACE_KEY); } catch { /* URL only */ }
    }
    if (choice === "offair") {
      // Retired dark studio. A preview link must never replace a different saved preference.
      choice = "night";
      try {
        if (window.localStorage.getItem(SURFACE_KEY) === "offair") window.localStorage.setItem(SURFACE_KEY, "night");
      } catch { /* URL-only mode */ }
    }
    const design = choice === "prism" ? "night" : choice === "folio" ? "dawn" : choice === "veil" ? "mist" : choice;
    const surface = findSurface(design === "8bit" || design === "8-bit" ? "eight" : design === "geek" ? "terminal" : design);
    if (surface) {
      root.setAttribute("data-design", surface.id);
      base.scheme = "ink";
      base.mode = surface.mode;
    }
    const qSkin = sp.get("skin");
    if (qSkin !== null) {
      const mapped = has(LEGACY_SKIN_MAP, qSkin) ? LEGACY_SKIN_MAP[qSkin]! : null;
      base.scheme = mapped?.scheme ?? DEFAULT_PREFS.scheme;
      base.mode = mapped?.mode ?? DEFAULT_PREFS.mode;
    }
    const qStyle = sp.get("style");
    if (qStyle !== null) base.scheme = legacyStyleScheme(qStyle);
    const qMode = sp.get("mode");
    if (qMode !== null) base.mode = normMode(qMode);
    const qDensity = sp.get("density");
    if (qDensity !== null) base.density = normDensity(qDensity);
    const qFontScale = parseFontScaleParam(sp.get("fontScale"));
    if (qFontScale !== null) base.fontScale = qFontScale;

    // Custom colors for the active polarity: every hex strictly validated (invalid -> ignored, never injected).
    const target: CustomModePalette = { ...base.custom[base.mode] };
    let customParams = false;
    for (const [param, key] of CUSTOM_URL_PARAMS) {
      const raw = sp.get(param);
      if (raw === null) continue;
      const hex = parseStrictHex(raw);
      if (hex === null) continue;
      target[key] = hex;
      customParams = true;
    }
    const qGuard = sp.get("guard");
    if (qGuard !== null) {
      const g = qGuard.trim().toLowerCase();
      if (g === "1" || g === "true" || g === "on") (target.autoGuard = true), (customParams = true);
      else if (g === "0" || g === "false" || g === "off") (target.autoGuard = false), (customParams = true);
    }
    if (customParams) {
      base.custom = sanitizeCustomStore({ ...base.custom, [base.mode]: target }, base.custom);
      base.customEdited = { ...base.customEdited, [base.mode]: true };
    }
    const qScheme = sp.get("scheme");
    if (qScheme !== null) base.scheme = normScheme(qScheme);
    else if (customParams) base.scheme = "custom";
  } catch {
    /* ignore malformed URLs */
  }
  return base;
}

const CUSTOM_URL_PARAMS: ReadonlyArray<readonly [string, "canvas" | "card" | "text" | "accent" | "border" | "optionBg" | "optionSelectedBg" | "dockBg"]> = [
  ["canvas", "canvas"],
  ["card", "card"],
  ["text", "text"],
  ["accent", "accent"],
  ["border", "border"],
  ["opt", "optionBg"],
  ["optsel", "optionSelectedBg"],
  ["dock", "dockBg"],
];

const root = document.documentElement;
// A surface uses Ink tokens as a base. Keep that internal base out of
// Standard's saved palette, including changes to sound and density in a theme.
const stored = readStored() ?? normalize({});
let standard = { scheme: stored.scheme, mode: stored.mode };
let current = initialPrefs();
if (!root.getAttribute?.("data-design")) standard = { scheme: current.scheme, mode: current.mode };

// Favicon sync: the browser tab strip stays dark while the OS is dark, whatever the app shows,
// and dark app themes likewise need the #F4F1EA rimmed duckie. Show dark when either OS or app
// is dark; show light only when both are light. Both <link data-favicon> entries per size carry
// the active href so browsers that ignore media on icons also stay in sync.
let faviconReady = false;
let faviconLinks: HTMLLinkElement[] = [];
const faviconHrefs: Record<string, string> = {};
let faviconOsQuery: MediaQueryList | null = null;

function isAppDark(el: HTMLElement): boolean {
  const surface = el.getAttribute?.("data-surface");
  if (surface === "dark" || surface === "light") return surface === "dark";
  return el.getAttribute?.("data-mode") === "dark";
}

function updateFavicon(): void {
  if (!faviconLinks.length) return;
  const tone = isAppDark(root) || !!faviconOsQuery?.matches ? "dark" : "light";
  for (const link of faviconLinks) {
    const key = `${link.getAttribute("sizes") ?? ""}:${tone}`;
    const next = faviconHrefs[key];
    if (next && link.getAttribute("href") !== next) link.setAttribute("href", next);
  }
}

function initFaviconSync(): void {
  if (faviconReady) return;
  faviconReady = true;
  if (typeof document.querySelectorAll !== "function") return;
  const found = Array.prototype.slice.call(document.querySelectorAll("link[data-favicon]")) as HTMLLinkElement[];
  if (!found.length) return;
  faviconLinks = found;
  for (const link of faviconLinks) {
    const tone = link.getAttribute("data-favicon");
    const sizes = link.getAttribute("sizes") ?? "";
    const href = link.getAttribute("href");
    if (tone && href) faviconHrefs[`${sizes}:${tone}`] = href;
  }
  faviconOsQuery = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  if (faviconOsQuery) {
    if (typeof faviconOsQuery.addEventListener === "function") faviconOsQuery.addEventListener("change", updateFavicon);
    else if (typeof faviconOsQuery.addListener === "function") faviconOsQuery.addListener(updateFavicon);
  }
  if (typeof MutationObserver === "function") {
    new MutationObserver(updateFavicon).observe(root, {
      attributes: true,
      attributeFilter: ["data-mode", "data-surface", "data-design"],
    });
  }
}

function apply(prefs: ThemePrefs, animate: boolean): ThemePrefs {
  current = normalize(prefs);
  if (animate) {
    root.classList.add("skin-switching");
    window.setTimeout(() => root.classList.remove("skin-switching"), 220);
  }
  root.removeAttribute("data-style");
  root.setAttribute("data-scheme", current.scheme);
  root.setAttribute("data-mode", current.mode);
  root.setAttribute("data-density", current.density);
  root.setAttribute("data-lite", String(!!current.lite));
  root.setAttribute("data-font-scale", current.fontScale);
  root.style.colorScheme = current.mode;
  const palette = resolvePalette(current);
  if (current.scheme === "custom") {
    const vars = paletteToCssVars(palette);
    for (const name of Object.keys(vars)) root.style.setProperty(name, vars[name]!);
    // Shadows / scrim follow the actual card luminance, not the polarity (dark canvas in Light, etc.).
    root.setAttribute("data-surface", isDarkSurface(palette.card) ? "dark" : "light");
  } else {
    for (const [, name] of PALETTE_CSS_VARS) root.style.removeProperty(name);
    root.removeAttribute("data-surface");
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  const edition = findSurface(root.getAttribute?.("data-design"));
  const active = current.scheme === "ink" && current.mode === edition?.mode;
  if (!active && edition) root.removeAttribute("data-design");
  const canvas = active && edition ? edition.canvas : palette.canvas;
  if (meta) meta.setAttribute("content", canvas);
  initFaviconSync();
  updateFavicon();
  try {
    (window as Window & { SwipedeckAndroid?: { setThemeMode?: (isDark: boolean) => void } }).SwipedeckAndroid?.setThemeMode?.(
      current.mode === "dark",
    );
  } catch {
    /* optional native Android bridge */
  }
  return current;
}

function snapshot(p: ThemePrefs): ThemePrefs {
  return { ...p, custom: cloneCustomStore(p.custom), customEdited: { ...p.customEdited } };
}

apply(current, false);

window.swipedeckPrefs = {
  key: PREFS_STORAGE_KEY,
  legacyKey: LEGACY_SKIN_KEY,
  schemes: SCHEME_IDS.slice(),
  presets: PRESET_SCHEME_IDS.slice(),
  modes: THEME_MODES.slice(),
  densities: DENSITY_MODES.slice(),
  fontScales: FONT_SCALES.slice(),
  get: () => snapshot(current),
  standard: () => ({ ...standard }),
  set(partial, opts) {
    const pc = partial?.custom;
    const next: ThemePrefs = {
      ...current,
      ...((partial ?? {}) as Partial<ThemePrefs>),
      // Invalid colors in a patch keep the current (valid) value of that slot.
      custom: pc
        ? sanitizeCustomStore(
            {
              light: { ...current.custom.light, ...(pc.light ?? {}) },
              dark: { ...current.custom.dark, ...(pc.dark ?? {}) },
            },
            current.custom,
          )
        : current.custom,
      customEdited: partial?.customEdited ? { ...current.customEdited, ...partial.customEdited } : current.customEdited,
    };
    const design = findSurface(root.getAttribute?.("data-design"));
    if ((partial.scheme && partial.scheme !== "ink") ||
      (partial.mode && design && partial.mode !== design.mode)) {
      root.removeAttribute("data-design");
      try { window.localStorage.removeItem(SURFACE_KEY); } catch { /* optional */ }
    }
    const applied = apply(next, opts?.animate !== false);
    if (!root.getAttribute?.("data-design")) standard = { scheme: applied.scheme, mode: applied.mode };
    save({ ...applied, ...standard });
    const detail = snapshot(applied);
    window.dispatchEvent(new CustomEvent("swipedeck:prefs", { detail }));
    window.dispatchEvent(new CustomEvent("swipedeck:skin", { detail }));
    return snapshot(applied);
  },
  resolvePalette: (prefs) => resolvePalette(normalize({ ...current, ...(prefs ?? {}) })),
  canvasColor: (scheme, mode, custom) =>
    resolvePalette({ scheme: normScheme(scheme), mode: normMode(mode), custom: sanitizeCustomStore(custom ?? current.custom, current.custom) }).canvas,
};
