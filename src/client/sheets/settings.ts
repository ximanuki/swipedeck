// Settings sheet: themes, 6 standard palettes + Custom (4 verbatim colors per polarity, auto-guard, detail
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
import { ApiError, type HealthResponse, fetchConnectQr, fetchDemoShareStatus, fetchHealth, postDemoShareStart, postDemoShareStop, postTestCard } from "../api";
import type { ConnectQrReachability, DemoShareStatusResponse, QueueResponse } from "../../shared/types";
import { androidCanOpenSettings, openAndroidAppSettings, WebPushClient } from "../web-push-client";
import { getNotificationPreference, setNotificationPreference } from "../feature-utils";
import { notifyBatchWorks, notifySwitchWorks, renderVersionLine } from "../android-app";
import { createAndroidNotifySwitch, getAndroidNotifyBridge, type AndroidNotifySwitch } from "../android-notify";
import { showMessage } from "../banner";
import { sanitizeQrSvg } from "../qr-sanitize";
import { copyText, showCopyToast } from "../clipboard";
import { icon } from "../icons";
import { findSurface } from "../surfaces";
import { materialSwatch } from "../material-swatch";
import { variationsFor } from "../variants";
import { openHistory } from "./history";
import { reduced } from "../motion";

export { copyText };

export interface SettingsDeps {
  fx: Fx;
  /** Glossary size for the 用語辞書 row. */
  lexCount: () => number;
  openLexicon: () => void;
  onDemoModeChange?: (mode: boolean | null) => void;
  onLiveSettingsOpen?: () => void;
  onSettingsOpen?: () => void;
  onSettingsSync?: () => void;
  onSettingsClose?: () => void;
}

let deps: SettingsDeps = { fx: null as unknown as Fx, lexCount: () => 0, openLexicon: () => {} };
let settingsBackdrop: HTMLElement = null as unknown as HTMLElement;
let pushAlerts: WebPushClient | undefined;
let androidNotify: AndroidNotifySwitch | null = null;
let lastProviders: { orca: boolean; inbox: boolean } | null = null;
export let serverDemoMode: boolean | null = null;
let connectionCheck = 0;
let lastQrUrl: string | null = null;
let lastQrReachability: ConnectQrReachability = "tailscale";
let qrLoading = false;
let activeQrTab: "live" | "demo" = "live";
let demoShareState: DemoShareStatusResponse | null = null;
let lastDemoQrUrl: string | null = null;
let demoShareDisabled = false;
let demoShareBusy = false;
let demoShareErrorText: string | null = null;
let demoCountdownTimer: number | null = null;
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

/** The glyph says it worked for a moment; the words, either way, are in the toast (read aloud too). */
function copyDone(btn: HTMLButtonElement, ok: boolean): void {
  showCopyToast(t(ok ? "settings.mcpCopied" : "chat.quote.copyFailed"), undefined, ok ? {} : { tone: "error" });
  window.clearTimeout(copyTimers.get(btn));
  btn.dataset.copied = String(ok);
  btn.replaceChildren(icon(ok ? "ownCheck" : "ownCopy"));
  if (!ok) return;
  deps.fx?.lockTick();
  const timer = window.setTimeout(() => {
    btn.dataset.copied = "false";
    btn.replaceChildren(icon("ownCopy"));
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
    btn.setAttribute("aria-label", t("copy.named", { name: t(btn.dataset.copyName!) }));
  });
}

function renderLiveQrMeta(reachability: ConnectQrReachability): void {
  lastQrReachability = reachability;
  const iphoneNote = document.getElementById("qrIphone");
  const https = lastQrUrl?.startsWith("https://");
  if (iphoneNote) iphoneNote.hidden = reachability === "local_only" || !https;
  const notice = document.getElementById("qrLiveTailscaleNotice");
  if (notice) {
    if (reachability === "local_only") notice.textContent = t("settings.qrLiveLocalNotice");
    else if (!https) notice.textContent = t("settings.qrLiveHttpNotice");
    else if (reachability === "tailscale") notice.textContent = t("settings.qrLiveTailscaleNotice");
    else notice.textContent = t("settings.qrLiveRemoteNotice");
  }
  const pill = document.getElementById("qrLiveStatusPill");
  if (pill) {
    pill.dataset.reachability = reachability;
    const key =
      reachability === "tailscale"
        ? "settings.qrLivePillTailscale"
        : reachability === "remote"
          ? https ? "settings.qrLivePillRemote" : "settings.qrLivePillHttp"
          : "settings.qrLivePillLocal";
    pill.textContent = t(key);
  }
  const warn = document.getElementById("qrLiveLocalWarn");
  if (warn) warn.hidden = reachability !== "local_only";
}

function stopDemoCountdownTimer(): void {
  if (demoCountdownTimer !== null) {
    window.clearInterval(demoCountdownTimer);
    demoCountdownTimer = null;
  }
}

function computeRemainingMinutes(state: DemoShareStatusResponse): number {
  const sec =
    state.expiresAt !== null
      ? Math.max(0, Math.ceil((state.expiresAt - Date.now()) / 1000))
      : Math.max(0, state.remainingSec);
  return Math.max(1, Math.ceil(sec / 60));
}

function renderDemoShareState(): void {
  const idleEl = document.getElementById("qrDemoIdle");
  const activeEl = document.getElementById("qrDemoActive");
  const startBtn = document.getElementById("qrDemoStartBtn") as HTMLButtonElement | null;
  const stopBtn = document.getElementById("qrDemoStopBtn") as HTMLButtonElement | null;
  const errEl = document.getElementById("qrDemoError");
  const stage = document.getElementById("qrDemoSvg");
  const urlEl = document.getElementById("qrDemoUrl");
  const remEl = document.getElementById("qrDemoRemaining");
  if (!idleEl || !activeEl || !startBtn || !stopBtn || !errEl || !stage || !urlEl || !remEl) return;

  if (demoShareState?.active && demoShareState.url && demoShareState.svg) {
    const safeHref = sanitizeHttpUrl(demoShareState.url);
    const parsedUrl = safeHref ? new URL(safeHref) : null;
    const safeUrl = parsedUrl && parsedUrl.origin !== "null" ? parsedUrl.origin : null;
    const safeSvg = sanitizeQrSvg(demoShareState.svg);
    if (safeUrl && safeSvg) {
      lastDemoQrUrl = safeUrl;
      idleEl.hidden = true;
      activeEl.hidden = false;
      errEl.hidden = true;
      errEl.textContent = "";
      stage.dataset.state = "ready";
      stage.replaceChildren(safeSvg);
      urlEl.textContent = safeUrl;
      remEl.textContent = t("settings.qrDemoRemaining", { m: computeRemainingMinutes(demoShareState) });
      stopBtn.disabled = demoShareBusy;
      stopBtn.textContent = demoShareBusy ? t("settings.qrDemoStopping") : t("settings.qrDemoStop");
      if (demoCountdownTimer === null) {
        demoCountdownTimer = window.setInterval(() => {
          if (!demoShareState?.active || demoShareState.expiresAt === null) {
            stopDemoCountdownTimer();
            return;
          }
          if (Date.now() >= demoShareState.expiresAt) {
            stopDemoCountdownTimer();
            void loadDemoShareStatus();
            return;
          }
          const el = document.getElementById("qrDemoRemaining");
          if (el) el.textContent = t("settings.qrDemoRemaining", { m: computeRemainingMinutes(demoShareState) });
        }, 15_000);
      }
      return;
    }
  }

  stopDemoCountdownTimer();
  lastDemoQrUrl = null;
  idleEl.hidden = false;
  activeEl.hidden = true;
  const noLan = demoShareState !== null && !demoShareState.lanAvailable;
  startBtn.disabled = demoShareBusy || demoShareDisabled || noLan;
  startBtn.textContent = demoShareBusy ? t("settings.qrDemoStarting") : t("settings.qrDemoStart");

  const msg = demoShareDisabled
    ? t("settings.qrDemoDisabled")
    : noLan
      ? t("settings.qrDemoNoLan")
      : demoShareErrorText;
  errEl.hidden = !msg;
  errEl.textContent = msg ?? "";
}

export function syncLiveSettings(): void {
  if (serverDemoMode === false && document.getElementById("settingsBackdrop")?.hidden === false) {
    deps.onLiveSettingsOpen?.();
  }
}

export function updateServerDemoMode(health: HealthResponse | QueueResponse): void {
  const previous = serverDemoMode;
  serverDemoMode = typeof health.demoMode === "boolean" ? health.demoMode : null;
  if (serverDemoMode !== previous) {
    deps.onDemoModeChange?.(serverDemoMode);
    syncLiveSettings();
  }
  syncQrDemoVisibility();
}

/** Fail-closed: block guest demo share UI and requests while mode is unconfirmed or demo. */
function isDemoShareBlocked(): boolean {
  return serverDemoMode !== false;
}

/** Test hook: reset the settings mode and guest share state. */
export function setDemoModeForTests(isDemo?: () => boolean | null, onLiveSettingsOpen?: () => void): void {
  deps = { ...deps, onLiveSettingsOpen };
  lastProviders = null;
  serverDemoMode = isDemo?.() ?? null;
  activeQrTab = "live";
  demoShareBusy = false;
  demoShareState = null;
  demoShareDisabled = false;
  demoShareErrorText = null;
  stopDemoCountdownTimer();
}

/**
 * #542 / #658: In demo mode (SWIPEDUCK_DEMO=1) or before /api/health confirms live mode, hide the
 * Guest demo tab and the redundant 1-tab switcher and keep only the Live ("My phone") QR panel.
 */
export function syncQrDemoVisibility(blocked: boolean = isDemoShareBlocked()): void {
  const tabs = document.getElementById("qrTabs");
  const liveTab = document.getElementById("qrTabLive");
  const demoTab = document.getElementById("qrTabDemo");
  const livePanel = document.getElementById("qrPanelLive");
  const demoPanel = document.getElementById("qrPanelDemo");
  if (tabs) tabs.hidden = blocked;
  if (demoTab) demoTab.hidden = blocked;
  if (blocked) {
    stopDemoCountdownTimer();
    demoShareState = null;
    demoShareDisabled = false;
    demoShareErrorText = null;
    activeQrTab = "live";
    if (liveTab) {
      liveTab.setAttribute("aria-selected", "true");
      liveTab.tabIndex = 0;
    }
    if (demoTab) {
      demoTab.setAttribute("aria-selected", "false");
      demoTab.tabIndex = -1;
    }
    if (livePanel) livePanel.hidden = false;
    if (demoPanel) demoPanel.hidden = true;
  } else if (livePanel && demoPanel) {
    const isLive = activeQrTab === "live";
    livePanel.hidden = !isLive;
    demoPanel.hidden = isLive;
  }
}

export async function loadDemoShareStatus(blocked: boolean = isDemoShareBlocked()): Promise<void> {
  if (demoShareBusy || blocked) return;
  demoShareErrorText = null;
  try {
    const res = await fetchDemoShareStatus();
    demoShareDisabled = false;
    demoShareState = res;
  } catch (e) {
    if (e instanceof ApiError && (e.status === 403 || e.code === "demo_share_disabled")) {
      demoShareDisabled = true;
      demoShareState = null;
    } else {
      demoShareErrorText = t("settings.qrDemoError", { err: (e as Error).message });
    }
  }
  renderDemoShareState();
}

async function handleDemoShareStart(): Promise<void> {
  if (demoShareBusy || isDemoShareBlocked()) return;
  demoShareBusy = true;
  demoShareErrorText = null;
  renderDemoShareState();
  try {
    const res = await postDemoShareStart(30);
    demoShareDisabled = false;
    demoShareState = res;
    deps.fx?.lockTick();
  } catch (e) {
    if (e instanceof ApiError && (e.status === 403 || e.code === "demo_share_disabled")) {
      demoShareDisabled = true;
      demoShareState = null;
    } else if (e instanceof ApiError && e.code === "lan_unavailable") {
      demoShareState = { ok: true, active: false, url: null, svg: null, expiresAt: null, remainingSec: 0, lanAvailable: false, note: "" };
    } else {
      demoShareErrorText = t("settings.qrDemoError", { err: (e as Error).message });
    }
  } finally {
    demoShareBusy = false;
    renderDemoShareState();
  }
}

async function handleDemoShareStop(): Promise<void> {
  if (demoShareBusy || isDemoShareBlocked()) return;
  demoShareBusy = true;
  demoShareErrorText = null;
  renderDemoShareState();
  try {
    await postDemoShareStop();
    demoShareState = { ok: true, active: false, url: null, svg: null, expiresAt: null, remainingSec: 0, lanAvailable: true, note: "" };
    deps.fx?.lockTick();
  } catch (e) {
    demoShareErrorText = t("settings.qrDemoError", { err: (e as Error).message });
  } finally {
    demoShareBusy = false;
    renderDemoShareState();
  }
}

export function selectQrTab(tab: "live" | "demo", opts: { fetchData?: boolean; demoMode?: boolean } = {}): void {
  const blocked = opts.demoMode ?? isDemoShareBlocked();
  const effectiveTab: "live" | "demo" = blocked ? "live" : tab;
  activeQrTab = effectiveTab;
  syncQrDemoVisibility(blocked);
  const liveTab = document.getElementById("qrTabLive");
  const demoTab = document.getElementById("qrTabDemo");
  const livePanel = document.getElementById("qrPanelLive");
  const demoPanel = document.getElementById("qrPanelDemo");
  if (liveTab && demoTab && livePanel && demoPanel) {
    const isLive = effectiveTab === "live";
    liveTab.setAttribute("aria-selected", String(isLive));
    liveTab.tabIndex = isLive ? 0 : -1;
    demoTab.setAttribute("aria-selected", String(!isLive));
    demoTab.tabIndex = isLive ? -1 : 0;
    livePanel.hidden = !isLive;
    demoPanel.hidden = isLive;
  }
  if (opts.fetchData !== false) {
    if (effectiveTab === "live") void loadConnectQr();
    else void loadDemoShareStatus(blocked);
  }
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
    renderLiveQrMeta(res.reachability ?? "local_only");
  } catch {
    lastQrUrl = null;
    stage.dataset.state = "error";
    stage.replaceChildren();
    const errMsg = document.createElement("span");
    errMsg.className = "qr-status";
    errMsg.textContent = t("settings.qrError");
    stage.appendChild(errMsg);
    urlEl.textContent = currentOrigin();
    renderLiveQrMeta("local_only");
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

/** The arrival-notification switch: native Android bridge, Web Push enrollment, or open-tab fallback. */
function drawNotifySwitch(): void {
  const notify = $("settingsNotify") as HTMLButtonElement;
  const live = $("settingsNotifyLive") as HTMLButtonElement;
  const osSettings = $("notifyOpenOsSettings") as HTMLButtonElement;
  $("notifyBatchRow").hidden = !notifyBatchWorks(window);
  if (androidNotify) {
    androidNotify.sync({
      notifyBtn: notify,
      notifyLabel: $("settingsNotifyLabel"),
      liveBtn: live,
      liveLabel: $("settingsNotifyLiveLabel"),
      hintEl: $("phonePushHint"),
      osSettingsBtn: osSettings,
      openAppBtn: $("notifyOpenApp") as HTMLButtonElement,
      forgetBtn: $("phonePushForget") as HTMLButtonElement,
      testBtn: $("pushTest") as HTMLButtonElement,
    });
    return;
  }
  live.hidden = true;
  osSettings.hidden = true;
  pushAlerts?.sync(notify, $("settingsNotifyLabel"), $("phonePushHint"),
    $("phonePushForget") as HTMLButtonElement, $("pushTest") as HTMLButtonElement);
  if (!pushAlerts || pushAlerts.pageFallback) {
    // Open-tab notifications only (no usable Web Push here): the local preference is the switch.
    const notifyOn = getNotificationPreference();
    notify.setAttribute("aria-checked", String(notifyOn));
    notify.disabled = false;
    notify.setAttribute("aria-disabled", "false");
    notify.removeAttribute("aria-busy");
    notify.dataset.pushState = pushAlerts?.current ?? "pageOnly";
    $("settingsNotifyLabel").textContent = notifyOn ? "ON" : "OFF";
  }
  // Legacy Android app: notifications are switched on in the app's own settings screen, one tap away.
  const canOpenApp = androidCanOpenSettings(window);
  $("notifyOpenApp").hidden = !canOpenApp;
  notify.hidden = !notifySwitchWorks(window);
  if (notify.hidden) {
    // No switch, so nothing to explain. Only an app too old for the button needs the way by hand.
    const hint = $("phonePushHint");
    hint.hidden = canOpenApp;
    hint.textContent = canOpenApp ? "" : t("webPush.androidManual");
  }
}

/**
 * A tap on a switch that cannot turn on: bring the reason forward (scroll, emphasis, read out again)
 * instead of doing nothing. When the check itself failed, the tap also checks again.
 */
function explainUnavailableSwitch(): void {
  const hint = $("phonePushHint");
  hint.hidden = false;
  hint.removeAttribute("data-nudge");
  void hint.offsetWidth; // restart the emphasis animation on every tap
  hint.dataset.nudge = "";
  // role=status re-announces only when the text changes: set it again.
  const text = hint.textContent ?? "";
  hint.textContent = "";
  hint.textContent = text;
  const openApp = $("notifyOpenApp");
  (openApp.hidden ? hint : openApp).scrollIntoView({ block: "nearest", behavior: reduced() ? "instant" : "smooth" });
  if (pushAlerts?.current === "retry") void refreshSettingsStatus();
}

export function syncSettingsUi(): void {
  const fx = deps.fx;
  if (!fx) return;
  const prefs = currentPrefs();
  const modeLabel = prefs.mode.toUpperCase();
  const theme = document.documentElement.dataset.design ?? "standard";
  $("themeChoiceName").textContent = findSurface(theme)?.name ?? "Standard";
  const hero = $("settingsThemes");
  hero.dataset.preview = theme;
  const id = findSurface(theme)?.id ?? "standard";
  hero.querySelector(".design-swatch")?.replaceChildren(materialSwatch(id, variationsFor(id).find(v => v.name === document.body.dataset.variant)));
  $("themeChoiceName").dataset.logo = id;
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

  $("settingsLite").setAttribute("aria-checked", String(!!prefs.lite));
  $("settingsLiteLabel").textContent = prefs.lite ? "ON" : "OFF";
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
  drawNotifySwitch();
  renderVersionLine($("settingsVersion"));
  deps.onSettingsSync?.();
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
  $("notifyFeedback").hidden = $("testFeedback").hidden = true;
  androidNotify?.refresh();
  syncSettingsUi();
  $("openSettings").setAttribute("aria-expanded", "true");
  $("openSettings").classList.add("is-active");
  const custom = $("colorTools") as HTMLDetailsElement;
  custom.open = !document.documentElement.dataset.design;
  showSheet(settingsBackdrop);
  settingsBackdrop.querySelector<HTMLElement>(".st-body")!.scrollTop = 0;
  deps.onSettingsOpen?.();
  syncLiveSettings();
  void refreshSettingsStatus();
}

function renderProviderStatus(): void {
  const demo = serverDemoMode === true;
  $("settingsDemo").hidden = !demo;
  $("settingsOrcaStatus").parentElement!.hidden = demo;
  $("settingsInboxStatus").parentElement!.hidden = demo;
  syncQrDemoVisibility();
  if (!lastProviders) {
    $("settingsInboxStatus").textContent = $("settingsOrcaStatus").textContent = t("settings.unknown");
    return;
  }
  $("settingsOrcaStatus").textContent = lastProviders.orca ? t("settings.connected") : t("settings.notDetected");
  $("settingsInboxStatus").textContent = lastProviders.inbox ? t("settings.active") : t("settings.off");
}

async function refreshSettingsStatus(): Promise<void> {
  const generation = ++connectionCheck;
  const status = $("settingsStatus");
  const retry = $("statusRetry") as HTMLButtonElement;
  status.setAttribute("aria-busy", "true");
  retry.disabled = true;
  try {
    const health = await fetchHealth();
    if (generation !== connectionCheck) return;
    if (!health.ok) throw new Error("Missing health status");
    void pushAlerts?.refresh(health);
    const providers = health.providers as { orca?: boolean; inbox?: boolean } | undefined;
    updateServerDemoMode(health);
    lastProviders = { orca: !!providers?.orca, inbox: !!providers?.inbox };
    $("settingsTestCard").hidden = !lastProviders.inbox || serverDemoMode !== false;
    retry.hidden = true;
  } catch {
    if (generation !== connectionCheck) return;
    lastProviders = null;
    void pushAlerts?.refresh(null);
    retry.hidden = false;
  } finally {
    if (generation === connectionCheck) {
      retry.disabled = false;
      status.removeAttribute("aria-busy");
      renderProviderStatus();
    }
  }
}

export function updateLiveConnectionStatus(status: "connected" | "connecting" | "offline"): void {
  const el = document.getElementById("settingsSseStatus");
  if (!el) return;
  el.dataset.status = status;
  const key = status === "connected" ? "conn.connected" : status === "connecting" ? "conn.connecting" : "conn.offline";
  el.textContent = t(key);
}

/**
 * Whether this device's Web Push currently delivers: true only when the client is `on`, undefined
 * while it is still checking (or not set up yet), false otherwise (stale, device limit, sync error…).
 * A hidden tab notifies by itself unless this is true or unknown.
 */
export function webPushDelivering(): boolean | undefined {
  const state = pushAlerts?.current;
  if (state === undefined || state === "checking") return undefined;
  return state === "on";
}

/**
 * Every live health probe (startup, reconnect, settings) reconciles the Web Push enrollment: a
 * subscription the server does not know (or knows without its keys) is enrolled again, an
 * interrupted removal is retried (SPEC §5.2).
 */
export function reconcileWebPush(health: HealthResponse): void {
  updateServerDemoMode(health);
  void pushAlerts?.refresh(health, { background: true });
}

export function closeSettings(): void {
  stopDemoCountdownTimer();
  hideSheet(settingsBackdrop);
  deps.onSettingsClose?.();
}

export function initSettingsSheet(d: SettingsDeps): HTMLElement {
  deps = d;
  const fx = d.fx;
  settingsBackdrop = registerSheet($("settingsBackdrop"), "settings", closeSettings);
  const body = settingsBackdrop.querySelector<HTMLElement>(".st-body")!;
  const nav = settingsBackdrop.querySelector<HTMLElement>(".st-sections")!;
  $("statusRetry").addEventListener("click", () => void refreshSettingsStatus());
  function feedback(id: "notifyFeedback" | "testFeedback", message: string) {
    if (settingsBackdrop.hidden) { showMessage(message, "error"); return; }
    const el = $(id);
    el.textContent = message;
    el.hidden = false;
    el.scrollIntoView({ block: "nearest" });
  }
  const library = $("pref-library");
  const desktop = matchMedia("(min-width: 900px)");
  const placeLibrary = () => {
    if (desktop.matches) nav.append(library);
    else body.insertBefore(library, $("pref-connection"));
  };
  placeLibrary();
  desktop.addEventListener("change", placeLibrary);
  const links = Array.from(nav.querySelectorAll<HTMLButtonElement>("[data-section]"));
  const sections = links.map(link => $("pref-" + link.dataset.section));
  const select = (current: number) => links.forEach((link, i) => {
    if (i === current) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  });
  links.forEach((link, i) => link.addEventListener("click", () => {
    const y = sections[i]!.getBoundingClientRect().top - sections[0]!.getBoundingClientRect().top;
    body.scrollTo({ top: Math.max(0, y), behavior: reduced() ? "instant" : "smooth" });
    select(i);
  }));
  let lastTop = 0;
  body.addEventListener("scroll", () => {
    if (body.scrollTop === lastTop) return;
    lastTop = body.scrollTop;
    const y = body.getBoundingClientRect().top + 64;
    const current = sections.findLastIndex(section => section.getBoundingClientRect().top <= y);
    select(body.scrollTop + body.clientHeight >= body.scrollHeight - 2 ? sections.length - 1 : Math.max(current, 0));
  }, { passive: true });
  $("openSettings").addEventListener("click", () => {
    select(0);
    if (!settingsBackdrop.hidden) closeSettings();
    else openSettings();
  });
  $("settingsClose").addEventListener("click", () => closeSettings());
  bindBackdropDismiss(settingsBackdrop, () => closeSettings());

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
    void copyText(payload).then((ok) => copyDone(btn, ok));
  });

  const qrGuide = document.getElementById("settingsQrGuide") as HTMLDetailsElement | null;
  syncQrDemoVisibility();
  qrGuide?.addEventListener("toggle", () => {
    if (qrGuide.open) {
      selectQrTab(activeQrTab, { fetchData: true });
    } else {
      stopDemoCountdownTimer();
    }
  });
  document.getElementById("qrTabs")?.addEventListener("click", (e) => {
    if (isDemoShareBlocked()) return;
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-qr-tab]");
    const tab = btn?.dataset.qrTab;
    if (tab !== "live" && tab !== "demo") return;
    selectQrTab(tab, { fetchData: true });
    fx.lockTick();
  });
  document.getElementById("qrTabs")?.addEventListener("keydown", (e) => {
    if (isDemoShareBlocked()) return;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const nextTab = activeQrTab === "live" ? "demo" : "live";
    selectQrTab(nextTab, { fetchData: true });
    document.getElementById(nextTab === "live" ? "qrTabLive" : "qrTabDemo")?.focus();
    fx.lockTick();
  });
  document.getElementById("qrCopyUrlBtn")?.addEventListener("click", (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    const payload = lastQrUrl || currentOrigin();
    void copyText(payload).then((ok) => copyDone(btn, ok));
  });
  document.getElementById("qrDemoCopyBtn")?.addEventListener("click", (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    if (!lastDemoQrUrl) return;
    void copyText(lastDemoQrUrl).then((ok) => copyDone(btn, ok));
  });
  document.getElementById("qrDemoStartBtn")?.addEventListener("click", () => {
    void handleDemoShareStart();
  });
  document.getElementById("qrDemoStopBtn")?.addEventListener("click", () => {
    void handleDemoShareStop();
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

  $("settingsLite").addEventListener("click", () => {
    window.swipedeckPrefs?.set({ lite: !currentPrefs().lite }, { animate: false });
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
    d.openLexicon();
  });
  $("languageSeg").addEventListener("click", (e) => {
    const opt = (e.target as HTMLElement).closest<HTMLElement>("[data-lang-opt]")?.dataset.langOpt;
    if (opt !== "ja" && opt !== "en") return;
    setLocale(opt as Locale);
    fx.lockTick();
  });
  const receiveCard = async (practice: boolean) => {
    const btn = $("settingsTestCard") as HTMLButtonElement;
    const label = $("settingsTestCardLabel");
    const quick = $("tryInbox") as HTMLButtonElement;
    if (btn.disabled || quick.disabled) return;
    $("testFeedback").hidden = true;
    quick.disabled = btn.disabled = true;
    quick.textContent = label.textContent = t("settings.testCardSending");
    try {
      await postTestCard(practice ? getLocale() : undefined);
      if (!practice) {
        closeSettings();
        showMessage(t("settings.testCardSent"), "ok", 3500);
      }
      window.dispatchEvent(new CustomEvent("swipedeck:queue-refresh"));
    } catch (e) {
      feedback("testFeedback", t("settings.testCardFailed", { err: (e as Error).message }));
    } finally {
      quick.disabled = btn.disabled = false;
      quick.textContent = t("queue.practice");
      label.textContent = t("settings.testCard");
    }
  };
  $("settingsTestCard").addEventListener("click", () => void receiveCard(false));
  $("tryInbox").addEventListener("click", () => void receiveCard(true));
  const androidBridge = getAndroidNotifyBridge(window);
  androidNotify = androidBridge
    ? createAndroidNotifySwitch(
        androidBridge,
        {
          onChange: () => drawNotifySwitch(),
          onDenied: () => drawNotifySwitch(),
        },
        window,
      )
    : null;
  if (androidNotify) {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        androidNotify?.refresh();
        if (!settingsBackdrop.hidden) drawNotifySwitch();
      }
    });
  }
  $("settingsNotifyLive").addEventListener("click", () => {
    if (!androidNotify) return;
    $("notifyFeedback").hidden = true;
    if (androidNotify.toggleLive()) fx.lockTick();
  });
  $("notifyOpenOsSettings").addEventListener("click", () => {
    if (!androidNotify) return;
    if (!androidNotify.openOsSettings()) {
      feedback("notifyFeedback", t("webPush.androidManual"));
    }
  });
  pushAlerts = new WebPushClient(drawNotifySwitch);
  if (!androidNotify && pushAlerts.apple) {
    $("settingsNotify").setAttribute("aria-describedby", "phonePushBadge phonePushHint");
    // Home Screen Web Push is not yet verified on a physical iPhone.
    $("phonePushBadge").hidden = false;
  } else {
    $("settingsNotify").setAttribute("aria-describedby", "phonePushHint");
  }
  pushAlerts.startPresence();
  $("phonePushForget").addEventListener("click", async () => {
    if (await pushAlerts?.forget()) fx.lockTick();
  });
  $("pushTest").addEventListener("click", async () => {
    const button = $("pushTest") as HTMLButtonElement;
    if (button.disabled) return;
    button.disabled = true;
    try {
      const sent = await pushAlerts?.sendTest();
      showMessage(t(sent ? "webPush.testSent" : "webPush.testFailed"), sent ? "ok" : "error", 3500);
    } finally {
      button.disabled = false;
    }
  });
  $("notifyOpenApp").addEventListener("click", () => {
    if (!openAndroidAppSettings(window)) {
      feedback("notifyFeedback", t("webPush.androidManual"));
    }
  });
  $("settingsNotify").addEventListener("click", async () => {
    $("notifyFeedback").hidden = true;
    $("phonePushHint").removeAttribute("data-nudge");
    if (androidNotify) {
      if (androidNotify.toggle()) fx.lockTick();
      return;
    }
    if (pushAlerts && !pushAlerts.pageFallback) {
      if (pushAlerts.unavailable) {
        explainUnavailableSwitch();
        return;
      }
      if (await pushAlerts.toggle()) fx.lockTick();
      return;
    }
    const currentlyOn = getNotificationPreference();
    if (currentlyOn) {
      setNotificationPreference(false);
    } else {
      if (typeof Notification === "undefined") {
        feedback("notifyFeedback", t("settings.notifyUnsupported"));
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
        feedback("notifyFeedback", t(permission === "denied" ? "settings.notifyDenied" : "settings.permissionRequired"));
        return;
      }
      setNotificationPreference(true);
    }
    syncSettingsUi();
    fx.lockTick();
  });
  $("settingsOpenHistory").addEventListener("click", () => {
    void openHistory();
  });
  document.addEventListener("swipedeck:locale", () => {
    if (!settingsBackdrop.hidden) {
      syncSettingsUi();
      renderProviderStatus();
      renderLiveQrMeta(lastQrReachability);
      if (!isDemoShareBlocked()) renderDemoShareState();
      updateLiveConnectionStatus((document.getElementById("settingsSseStatus")?.dataset.status as "connected" | "connecting" | "offline") ?? "offline");
    }
  });
  return settingsBackdrop;
}
