// Settings sheet: 5 color schemes + Custom (4 verbatim colors per polarity, auto-guard, detail
// overrides), Light / Dark, density, sound, and the glossary entry point.

import { bindBackdropDismiss } from "../backdrop";
import { cloneCustomStore, contrastRatio, CUSTOM_ADV_KEYS, DEFAULT_CUSTOM_THEME, DEFAULT_PREFS, getSchemeSpec, isPresetScheme, parseStrictHex, presetToCustomPalette, type ColorSchemeId, type CustomAdvKey, type CustomModePalette, type DensityMode, type ThemeMode, type ThemePrefs } from "../../shared/themes";
import type {} from "../skin-init";
import { $ } from "../dom";
import type { Fx } from "../fx";
import { hideSheet, registerSheet, showSheet } from "./base";

export interface SettingsDeps {
  fx: Fx;
  /** Glossary size for the 用語辞書 row. */
  lexCount: () => number;
  openLexicon: () => void;
}

let deps: SettingsDeps = { fx: null as unknown as Fx, lexCount: () => 0, openLexicon: () => {} };
let settingsBackdrop: HTMLElement = null as unknown as HTMLElement;

export function currentPrefs(): ThemePrefs {
  return window.swipedeckPrefs?.get() ?? { ...DEFAULT_PREFS, custom: cloneCustomStore(DEFAULT_CUSTOM_THEME), customEdited: {} };
}

type CustomBaseKey = "canvas" | "card" | "text" | "accent";
const CUSTOM_BASE_KEYS: readonly CustomBaseKey[] = ["canvas", "card", "text", "accent"];
const capKey = (k: string) => k[0]!.toUpperCase() + k.slice(1);

/** Contrast pill copy: inkPrimary on card, e.g. "対比 16.4:1 AAA" / "対比 2.1:1 低め". */
function contrastBadge(ratio: number): { text: string; grade: "aaa" | "aa" | "low" } {
  const r = `${(Math.floor(ratio * 10) / 10).toFixed(1)}:1`;
  if (ratio >= 7) return { text: `対比 ${r} AAA`, grade: "aaa" };
  if (ratio >= 4.5) return { text: `対比 ${r} AA`, grade: "aa" };
  return { text: `対比 ${r} 低め`, grade: "low" };
}

function setColorPair(colorEl: HTMLInputElement, hexEl: HTMLInputElement, hex: string): void {
  // Never fight the native picker or a half-typed code while the user is in it.
  if (document.activeElement !== colorEl) colorEl.value = hex.toLowerCase();
  if (document.activeElement !== hexEl) {
    hexEl.value = hex;
    hexEl.closest(".cs-field")?.classList.remove("is-invalid");
  }
  const swatch = colorEl.closest<HTMLElement>(".cs-color");
  swatch?.style.setProperty("--swatch", hex);
}

function syncCustomPanel(prefs: ThemePrefs): void {
  const panel = $("customSchemePanel");
  panel.hidden = prefs.scheme !== "custom";
  const c = prefs.custom[prefs.mode];
  for (const key of CUSTOM_BASE_KEYS) {
    setColorPair($(`custom${capKey(key)}Color`) as HTMLInputElement, $(`custom${capKey(key)}Hex`) as HTMLInputElement, c[key]);
  }
  $("customGuardToggle").setAttribute("aria-checked", String(c.autoGuard));
  const pal = window.swipedeckPrefs?.resolvePalette({ ...prefs, scheme: "custom" });
  if (pal) {
    const badge = contrastBadge(contrastRatio(pal.inkPrimary, pal.card));
    const el = $("customContrastBadge");
    el.textContent = badge.text;
    el.dataset.grade = badge.grade;
  }
  let overrides = 0;
  for (const key of CUSTOM_ADV_KEYS) {
    const own = c[key] ?? null;
    if (own) overrides++;
    const effective = own ?? pal?.[key] ?? "#808080";
    const item = panel.querySelector<HTMLElement>(`[data-adv-item="${key}"]`)!;
    item.dataset.auto = String(!own);
    const colorEl = panel.querySelector<HTMLInputElement>(`[data-adv-color="${key}"]`)!;
    const hexEl = panel.querySelector<HTMLInputElement>(`[data-adv-hex="${key}"]`)!;
    if (document.activeElement !== colorEl) colorEl.value = effective.toLowerCase();
    colorEl.closest<HTMLElement>(".cs-color")?.style.setProperty("--swatch", effective);
    if (document.activeElement !== hexEl) hexEl.value = effective;
    hexEl.placeholder = effective;
    const clear = panel.querySelector<HTMLButtonElement>(`[data-adv-clear="${key}"]`)!;
    clear.hidden = !own;
    clear.disabled = !own;
  }
  const count = $("customAdvCount");
  count.textContent = overrides ? `${overrides} 件` : "自動";
  count.dataset.active = String(overrides > 0);
}

export function syncSettingsUi(): void {
  const fx = deps.fx;
  if (!fx) return;
  const prefs = currentPrefs();
  const modeLabel = prefs.mode.toUpperCase();
  $("settingsPresetMeta").textContent = isPresetScheme(prefs.scheme)
    ? `${getSchemeSpec(prefs.scheme).code} ${getSchemeSpec(prefs.scheme).label} · ${modeLabel}`
    : `Custom · ${modeLabel}`;

  document.querySelectorAll<HTMLElement>("[data-scheme-opt]").forEach((el) => {
    const on = el.dataset.schemeOpt === prefs.scheme;
    el.setAttribute("aria-checked", String(on));
    el.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll<HTMLElement>("[data-mode-opt]").forEach((el) => {
    const on = el.dataset.modeOpt === prefs.mode;
    el.setAttribute("aria-checked", String(on));
    el.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll<HTMLElement>("[data-density-opt]").forEach((el) => {
    const on = el.dataset.densityOpt === prefs.density;
    el.setAttribute("aria-checked", String(on));
    el.tabIndex = on ? 0 : -1;
  });
  syncCustomPanel(prefs);

  const soundBtn = $("settingsSound");
  soundBtn.setAttribute("aria-checked", String(prefs.sound));
  $("settingsSoundLabel").textContent = prefs.sound ? "ON" : "OFF";
  fx.soundOn = prefs.sound;
  if (!prefs.sound) fx.holdStop();

  $("settingsLexCount").textContent = `${deps.lexCount()}語`;
}

function selectScheme(id: ColorSchemeId): void {
  const prefs = currentPrefs();
  if (id === "custom" && prefs.scheme !== "custom" && isPresetScheme(prefs.scheme)) {
    // First trip into Custom: every polarity the user has not made their own starts from the preset
    // they are looking at, so switching into Custom keeps the current deck.
    const seed: { light?: CustomModePalette; dark?: CustomModePalette } = {};
    for (const m of ["light", "dark"] as const) if (!prefs.customEdited?.[m]) seed[m] = presetToCustomPalette(prefs.scheme, m);
    window.swipedeckPrefs?.set({ scheme: "custom", custom: seed });
  } else {
    window.swipedeckPrefs?.set({ scheme: id });
  }
}

/** Live customizer edit on the ACTIVE polarity: instant (no transition), persisted and marked as the user's own. */
function editCustom(patch: Partial<CustomModePalette>, animate = false): void {
  const mode = currentPrefs().mode;
  window.swipedeckPrefs?.set({ scheme: "custom", custom: { [mode]: patch }, customEdited: { [mode]: true } }, { animate });
}

export function openSettings(): void {
  syncSettingsUi();
  $("openSettings").setAttribute("aria-expanded", "true");
  $("openSettings").classList.add("is-active");
  showSheet(settingsBackdrop);
}

export function closeSettings(): void {
  hideSheet(settingsBackdrop);
}

export function initSettingsSheet(d: SettingsDeps): HTMLElement {
  deps = d;
  const fx = d.fx;
  settingsBackdrop = registerSheet($("settingsBackdrop"), "settings");
  $("openSettings").addEventListener("click", () => {
    if (!settingsBackdrop.hidden) hideSheet(settingsBackdrop);
    else openSettings();
  });
  $("settingsClose").addEventListener("click", () => hideSheet(settingsBackdrop));
  bindBackdropDismiss(settingsBackdrop, () => hideSheet(settingsBackdrop));

  $("schemeGrid").addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-scheme-opt]");
    if (!btn?.dataset.schemeOpt) return;
    selectScheme(btn.dataset.schemeOpt as ColorSchemeId);
    fx.lockTick();
  });
  $("schemeGrid").addEventListener("keydown", (e) => {
    const keys: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    const step = keys[e.key];
    if (!step) return;
    e.preventDefault();
    const opts = [...document.querySelectorAll<HTMLElement>("[data-scheme-opt]")];
    const at = Math.max(0, opts.findIndex((o) => o.getAttribute("aria-checked") === "true"));
    const next = opts[(at + step + opts.length) % opts.length]!;
    selectScheme(next.dataset.schemeOpt as ColorSchemeId);
    next.focus();
  });

  // Base colors: picker -> live; hex text -> live on a valid 6-hex match, normalized on change / blur,
  // reverted to the stored hex when left invalid.
  function wireHexInput(hexEl: HTMLInputElement, apply: (hex: string) => void, stored: () => string): void {
    const field = hexEl.closest(".cs-field") ?? hexEl.closest(".cs-adv-ctrl");
    hexEl.addEventListener("input", () => {
      const raw = hexEl.value.trim().replace(/^#/, "");
      const ok = /^[0-9a-fA-F]{6}$/.test(raw);
      field?.classList.toggle("is-invalid", raw.length >= 6 && !ok);
      if (ok) apply(`#${raw.toUpperCase()}`);
    });
    const commit = () => {
      const hex = parseStrictHex(hexEl.value);
      field?.classList.remove("is-invalid");
      if (hex && hex !== stored()) apply(hex);
      hexEl.value = hex ?? stored();
      syncSettingsUi();
    };
    hexEl.addEventListener("change", commit);
    hexEl.addEventListener("blur", commit);
    hexEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        hexEl.blur();
      }
    });
  }

  for (const key of CUSTOM_BASE_KEYS) {
    const colorEl = $(`custom${capKey(key)}Color`) as HTMLInputElement;
    const hexEl = $(`custom${capKey(key)}Hex`) as HTMLInputElement;
    const fromPicker = () => editCustom({ [key]: colorEl.value.toUpperCase() });
    colorEl.addEventListener("input", fromPicker);
    colorEl.addEventListener("change", fromPicker);
    wireHexInput(hexEl, (hex) => editCustom({ [key]: hex }), () => currentPrefs().custom[currentPrefs().mode][key]);
  }

  for (const key of CUSTOM_ADV_KEYS) {
    const colorEl = document.querySelector<HTMLInputElement>(`[data-adv-color="${key}"]`)!;
    const hexEl = document.querySelector<HTMLInputElement>(`[data-adv-hex="${key}"]`)!;
    const fromPicker = () => editCustom({ [key]: colorEl.value.toUpperCase() } as Partial<CustomModePalette>);
    colorEl.addEventListener("input", fromPicker);
    colorEl.addEventListener("change", fromPicker);
    wireHexInput(
      hexEl,
      (hex) => editCustom({ [key]: hex } as Partial<CustomModePalette>),
      () => {
        const prefs = currentPrefs();
        return prefs.custom[prefs.mode][key] ?? window.swipedeckPrefs?.resolvePalette(prefs)[key] ?? "#808080";
      },
    );
  }

  $("customSchemePanel").addEventListener("click", (e) => {
    const clear = (e.target as HTMLElement).closest<HTMLElement>("[data-adv-clear]");
    if (!clear?.dataset.advClear) return;
    editCustom({ [clear.dataset.advClear as CustomAdvKey]: null } as Partial<CustomModePalette>, true);
    fx.lockTick();
  });

  $("customGuardToggle").addEventListener("click", () => {
    const prefs = currentPrefs();
    editCustom({ autoGuard: !prefs.custom[prefs.mode].autoGuard }, true);
    fx.lockTick();
  });

  $("customCopyPreset").addEventListener("change", (e) => {
    const sel = e.target as HTMLSelectElement;
    const id = sel.value;
    sel.selectedIndex = 0;
    if (!isPresetScheme(id)) return;
    editCustom(presetToCustomPalette(id, currentPrefs().mode), true);
    fx.lockTick();
  });

  $("customSchemeReset").addEventListener("click", () => {
    const mode = currentPrefs().mode;
    const def = DEFAULT_CUSTOM_THEME[mode];
    window.swipedeckPrefs?.set({
      scheme: "custom",
      custom: { [mode]: { ...def, border: null, optionBg: null, optionSelectedBg: null, dockBg: null } },
      customEdited: { [mode]: false },
    });
    fx.lockTick();
  });

  $("modeSeg").addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-mode-opt]");
    if (!btn?.dataset.modeOpt) return;
    window.swipedeckPrefs?.set({ mode: btn.dataset.modeOpt as ThemeMode });
    fx.lockTick();
  });

  $("densitySeg").addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-density-opt]");
    if (!btn?.dataset.densityOpt) return;
    window.swipedeckPrefs?.set({ density: btn.dataset.densityOpt as DensityMode });
    fx.lockTick();
  });

  /** Roving-tabIndex radiogroup arrows (same model as #schemeGrid): moves focus and selects. */
  function wireRadioArrows(groupId: string, optSelector: string, select: (opt: HTMLElement) => void): void {
    $(groupId).addEventListener("keydown", (e) => {
      const keys: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
      const step = keys[e.key];
      if (!step) return;
      e.preventDefault();
      const opts = [...$(groupId).querySelectorAll<HTMLElement>(optSelector)];
      const at = Math.max(0, opts.findIndex((o) => o.getAttribute("aria-checked") === "true"));
      const next = opts[(at + step + opts.length) % opts.length]!;
      select(next);
      next.focus();
    });
  }
  wireRadioArrows("modeSeg", "[data-mode-opt]", (opt) => {
    window.swipedeckPrefs?.set({ mode: opt.dataset.modeOpt as ThemeMode });
    fx.lockTick();
  });
  wireRadioArrows("densitySeg", "[data-density-opt]", (opt) => {
    window.swipedeckPrefs?.set({ density: opt.dataset.densityOpt as DensityMode });
    fx.lockTick();
  });

  $("settingsSound").addEventListener("click", () => {
    const cur = window.swipedeckPrefs?.get().sound ?? fx.soundOn;
    const next = !cur;
    fx.soundOn = next;
    window.swipedeckPrefs?.set({ sound: next });
    if (next) {
      void fx.preload();
      fx.lockTick();
    } else {
      fx.holdStop();
    }
  });
  $("settingsOpenLexicon").addEventListener("click", () => {
    hideSheet(settingsBackdrop);
    d.openLexicon();
  });
  return settingsBackdrop;
}
