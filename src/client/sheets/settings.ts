// Settings sheet: 5 color schemes + Custom (4 verbatim colors per polarity, auto-guard, detail
// overrides), Light / Dark, density, sound, and the glossary entry point.

import { bindBackdropDismiss } from "../backdrop";
import { cloneCustomStore, contrastRatio, CUSTOM_ADV_KEYS, DEFAULT_CUSTOM_THEME, DEFAULT_PREFS, getSchemeSpec, isFontScale, isPresetScheme, parseStrictHex, presetToCustomPalette, type ColorSchemeId, type CustomAdvKey, type CustomModePalette, type DensityMode, type FontScale, type ThemeMode, type ThemePrefs } from "../../shared/themes";
import { buildClaudeHookSettingsSnippet, buildHttpMcpSnippet, buildMcpEndpoint, MCP_DOCTOR_CMD } from "../../shared/mcp-guide";
import { sanitizeHttpUrl } from "../../shared/links";
import type {} from "../skin-init";
import { $ } from "../dom";
import type { Fx } from "../fx";
import { hideSheet, registerSheet, showSheet } from "./base";
import { getLocale, setLocale, t, type Locale } from "../i18n";
import { fetchConnectQr, fetchHealth, postTestCard } from "../api";
import { getNotificationPreference, setNotificationPreference } from "../feature-utils";
import { showMessage } from "../banner";
import { sanitizeQrSvg } from "../qr-sanitize";
import { openHistory } from "./history";

export interface SettingsDeps {
  fx: Fx;
  /** Glossary size for the 用語辞書 row. */
  lexCount: () => number;
  openLexicon: () => void;
}

let deps: SettingsDeps = { fx: null as unknown as Fx, lexCount: () => 0, openLexicon: () => {} };
let settingsBackdrop: HTMLElement = null as unknown as HTMLElement;
let lastProviders: { orca: boolean; inbox: boolean } | null = null;
let lastQrUrl: string | null = null;
let qrLoading = false;
const copyTimers = new WeakMap<HTMLButtonElement, number>();

export function currentOrigin(origin = typeof window !== "undefined" ? window.location?.origin : undefined): string {
  return origin && origin !== "null" ? origin : "http://127.0.0.1:4177";
}

function mcpCopyPayload(kind: string): string | null {
  const origin = currentOrigin();
  if (kind === "endpoint") return buildMcpEndpoint(origin);
  if (kind === "doctor") return MCP_DOCTOR_CMD;
  if (kind === "json") return buildHttpMcpSnippet(origin);
  if (kind === "claude-hook") return buildClaudeHookSettingsSnippet();
  return null;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall back to execCommand for Android WebView / restricted clipboard contexts */
  }
  let ta: HTMLTextAreaElement | null = null;
  try {
    ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    return typeof document.execCommand === "function" ? document.execCommand("copy") : false;
  } catch {
    return false;
  } finally {
    ta?.remove();
  }
}

function flashCopyButton(btn: HTMLButtonElement): void {
  const prev = copyTimers.get(btn);
  if (prev !== undefined) window.clearTimeout(prev);
  btn.dataset.copied = "true";
  btn.textContent = t("settings.mcpCopied");
  deps.fx?.lockTick();
  const timer = window.setTimeout(() => {
    btn.dataset.copied = "false";
    btn.textContent = t("settings.mcpCopy");
    copyTimers.delete(btn);
  }, 1800);
  copyTimers.set(btn, timer);
}

function syncMcpGuide(): void {
  const origin = currentOrigin();
  const endpointEl = document.getElementById("mcpEndpointValue");
  if (endpointEl) endpointEl.textContent = buildMcpEndpoint(origin);
  const doctorEl = document.getElementById("mcpDoctorCmd");
  if (doctorEl) doctorEl.textContent = MCP_DOCTOR_CMD;
  const jsonEl = document.getElementById("mcpHttpJson");
  if (jsonEl) jsonEl.textContent = buildHttpMcpSnippet(origin);
  const hookEl = document.getElementById("mcpClaudeHookJson");
  if (hookEl) hookEl.textContent = buildClaudeHookSettingsSnippet();
  document.querySelectorAll<HTMLButtonElement>("[data-mcp-copy], [data-qr-copy]").forEach((btn) => {
    btn.textContent = t(btn.dataset.copied === "true" ? "settings.mcpCopied" : "settings.mcpCopy");
  });
}

async function loadConnectQr(): Promise<void> {
  if (qrLoading) return;
  const stage = document.getElementById("settingsQrSvg");
  const urlEl = document.getElementById("settingsQrUrl");
  if (!stage || !urlEl) return;
  qrLoading = true;
  stage.dataset.state = "loading";
  stage.replaceChildren();
  const loadingMsg = document.createElement("span");
  loadingMsg.className = "qr-status";
  loadingMsg.textContent = t("settings.qrLoading");
  stage.appendChild(loadingMsg);
  try {
    const res = await fetchConnectQr();
    const safeHref = sanitizeHttpUrl(res.url);
    const parsedUrl = safeHref ? new URL(safeHref) : null;
    const safeUrl = parsedUrl && parsedUrl.origin !== "null" ? parsedUrl.origin : null;
    const safeSvg = sanitizeQrSvg(res.svg);
    if (!safeUrl || !safeSvg) throw new Error("invalid_qr");
    lastQrUrl = safeUrl;
    stage.dataset.state = "ready";
    stage.replaceChildren(safeSvg);
    urlEl.textContent = safeUrl;
  } catch {
    lastQrUrl = null;
    stage.dataset.state = "error";
    stage.replaceChildren();
    const errMsg = document.createElement("span");
    errMsg.className = "qr-status";
    errMsg.textContent = t("settings.qrError");
    stage.appendChild(errMsg);
    urlEl.textContent = currentOrigin();
  } finally {
    qrLoading = false;
  }
}

export function currentPrefs(): ThemePrefs {
  return window.swipedeckPrefs?.get() ?? { ...DEFAULT_PREFS, custom: cloneCustomStore(DEFAULT_CUSTOM_THEME), customEdited: {} };
}

type CustomBaseKey = "canvas" | "card" | "text" | "accent";
const CUSTOM_BASE_KEYS: readonly CustomBaseKey[] = ["canvas", "card", "text", "accent"];
const capKey = (k: string) => k[0]!.toUpperCase() + k.slice(1);

/** Contrast pill copy: inkPrimary on card, e.g. "対比 16.4:1 AAA" / "対比 2.1:1 低め". */
function contrastBadge(ratio: number): { text: string; grade: "aaa" | "aa" | "low" } {
  const r = `${(Math.floor(ratio * 10) / 10).toFixed(1)}:1`;
  if (ratio >= 7) return { text: t("settings.contrastAaa", { ratio: r }), grade: "aaa" };
  if (ratio >= 4.5) return { text: t("settings.contrastAa", { ratio: r }), grade: "aa" };
  return { text: t("settings.contrastLow", { ratio: r }), grade: "low" };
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
    const colorInput = $(`custom${capKey(key)}Color`) as HTMLInputElement;
    const hexInput = $(`custom${capKey(key)}Hex`) as HTMLInputElement;
    const label = t(`settings.${key}`);
    colorInput.setAttribute("aria-label", t("settings.chooseCustomColor", { label }));
    hexInput.setAttribute("aria-label", t("settings.customColorCode", { label }));
    setColorPair(colorInput, hexInput, c[key]);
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
    const label = t(`settings.${key === "optionBg" ? "optionSurface" : key === "optionSelectedBg" ? "selectedSurface" : key === "dockBg" ? "dock" : "border"}`);
    colorEl.setAttribute("aria-label", t("settings.chooseCustomColor", { label }));
    hexEl.setAttribute("aria-label", t("settings.customColorCode", { label }));
    clear.setAttribute("aria-label", t("settings.clearAuto", { label }));
    clear.hidden = !own;
    clear.disabled = !own;
  }
  const count = $("customAdvCount");
  count.textContent = overrides ? t("settings.overrideCount", { n: overrides }) : t("settings.automatic");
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
  document.querySelectorAll<HTMLElement>("[data-font-scale-opt]").forEach((el) => {
    const on = el.dataset.fontScaleOpt === prefs.fontScale;
    el.setAttribute("aria-pressed", String(on));
    el.tabIndex = on ? 0 : -1;
  });
  syncCustomPanel(prefs);
  syncMcpGuide();

  const soundBtn = $("settingsSound");
  soundBtn.setAttribute("aria-checked", String(prefs.sound));
  $("settingsSoundLabel").textContent = prefs.sound ? "ON" : "OFF";
  fx.soundOn = prefs.sound;
  if (!prefs.sound) fx.holdStop();

  $("settingsLexCount").textContent = t("lex.count", { n: deps.lexCount() });
  document.querySelectorAll<HTMLElement>("[data-lang-opt]").forEach((el) => {
    const on = el.dataset.langOpt === getLocale();
    el.setAttribute("aria-checked", String(on));
    el.tabIndex = on ? 0 : -1;
  });
  renderProviderStatus();
  const notify = $("settingsNotify");
  const notifyOn = getNotificationPreference();
  notify.setAttribute("aria-checked", String(notifyOn));
  $("settingsNotifyLabel").textContent = notifyOn ? "ON" : "OFF";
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
  void refreshSettingsStatus();
}

function renderProviderStatus(): void {
  if (!lastProviders) return;
  $("settingsOrcaStatus").textContent = lastProviders.orca ? t("settings.connected") : t("settings.notDetected");
  $("settingsInboxStatus").textContent = lastProviders.inbox ? t("settings.active") : t("settings.off");
}

async function refreshSettingsStatus(): Promise<void> {
  const orca = $("settingsOrcaStatus");
  const inbox = $("settingsInboxStatus");
  orca.textContent = "…";
  inbox.textContent = "…";
  try {
    const health = await fetchHealth();
    const providers = health.providers as { orca?: boolean; inbox?: boolean } | undefined;
    lastProviders = { orca: !!providers?.orca, inbox: !!providers?.inbox };
  } catch {
    lastProviders = { orca: false, inbox: false };
  }
  renderProviderStatus();
}

export function updateLiveConnectionStatus(status: "connected" | "connecting" | "offline"): void {
  const el = document.getElementById("settingsSseStatus");
  if (!el) return;
  el.dataset.status = status;
  const key = status === "connected" ? "conn.connected" : status === "connecting" ? "conn.connecting" : "conn.offline";
  el.textContent = t(key);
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

  $("fontScaleSeg").addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-font-scale-opt]");
    if (!btn || !isFontScale(btn.dataset.fontScaleOpt)) return;
    window.swipedeckPrefs?.set({ fontScale: btn.dataset.fontScaleOpt as FontScale });
    fx.lockTick();
  });

  $("settingsMcpGuide").addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-mcp-copy]");
    if (!btn) return;
    const payload = mcpCopyPayload(btn.dataset.mcpCopy ?? "");
    if (!payload) return;
    void copyText(payload).then((ok) => {
      if (ok) flashCopyButton(btn);
    });
  });

  const qrGuide = document.getElementById("settingsQrGuide") as HTMLDetailsElement | null;
  qrGuide?.addEventListener("toggle", () => {
    if (qrGuide.open) void loadConnectQr();
  });
  document.getElementById("qrCopyUrlBtn")?.addEventListener("click", (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    const payload = lastQrUrl || currentOrigin();
    void copyText(payload).then((ok) => {
      if (ok) flashCopyButton(btn);
    });
  });

  /** Roving-tabIndex group arrows (same model as #schemeGrid): moves focus and selects. */
  function wireRadioArrows(groupId: string, optSelector: string, select: (opt: HTMLElement) => void, activeAttr: "aria-checked" | "aria-pressed" = "aria-checked"): void {
    $(groupId).addEventListener("keydown", (e) => {
      const keys: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
      const step = keys[e.key];
      if (!step) return;
      e.preventDefault();
      const opts = [...$(groupId).querySelectorAll<HTMLElement>(optSelector)];
      const at = Math.max(0, opts.findIndex((o) => o.getAttribute(activeAttr) === "true"));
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
  wireRadioArrows(
    "fontScaleSeg",
    "[data-font-scale-opt]",
    (opt) => {
      if (!isFontScale(opt.dataset.fontScaleOpt)) return;
      window.swipedeckPrefs?.set({ fontScale: opt.dataset.fontScaleOpt as FontScale });
      fx.lockTick();
    },
    "aria-pressed",
  );
  wireRadioArrows("languageSeg", "[data-lang-opt]", (opt) => {
    const lang = opt.dataset.langOpt;
    if (lang !== "ja" && lang !== "en") return;
    setLocale(lang as Locale);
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
  $("languageSeg").addEventListener("click", (e) => {
    const opt = (e.target as HTMLElement).closest<HTMLElement>("[data-lang-opt]")?.dataset.langOpt;
    if (opt !== "ja" && opt !== "en") return;
    setLocale(opt as Locale);
    fx.lockTick();
  });
  $("settingsTestCard").addEventListener("click", async () => {
    const btn = $("settingsTestCard") as HTMLButtonElement;
    const label = $("settingsTestCardLabel");
    btn.disabled = true;
    label.textContent = t("settings.testCardSending");
    try {
      await postTestCard();
      hideSheet(settingsBackdrop);
      showMessage(t("settings.testCardSent"), "ok", 3500);
      window.dispatchEvent(new CustomEvent("swipedeck:queue-refresh"));
    } catch (e) {
      showMessage(t("settings.testCardFailed", { err: (e as Error).message }), "error");
    } finally {
      btn.disabled = false;
      label.textContent = t("settings.testCard");
    }
  });
  $("settingsNotify").addEventListener("click", async () => {
    const currentlyOn = getNotificationPreference();
    if (currentlyOn) {
      setNotificationPreference(false);
    } else {
      if (typeof Notification === "undefined") {
        showMessage(t("settings.notifyUnsupported"), "error");
        return;
      }
      let permission = Notification.permission;
      if (permission === "default") {
        try {
          permission = await Notification.requestPermission();
        } catch {
          permission = "denied";
        }
      }
      if (permission !== "granted") {
        showMessage(permission === "denied" ? t("settings.notifyDenied") : t("settings.permissionRequired"), "error");
        return;
      }
      setNotificationPreference(true);
    }
    syncSettingsUi();
    fx.lockTick();
  });
  $("settingsOpenHistory").addEventListener("click", () => {
    hideSheet(settingsBackdrop);
    void openHistory();
  });
  document.addEventListener("swipedeck:locale", () => {
    if (!settingsBackdrop.hidden) {
      syncSettingsUi();
      renderProviderStatus();
      updateLiveConnectionStatus((document.getElementById("settingsSseStatus")?.dataset.status as "connected" | "connecting" | "offline") ?? "offline");
    }
  });
  return settingsBackdrop;
}
