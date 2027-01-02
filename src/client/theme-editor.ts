// Local appearance store. Only raster files and validated theme values are
// accepted. No original filename, URL, image bytes or color is sent to the server.
import { showDialog } from "./overlay-stack";
import { contrastRatio, parseStrictHex } from "../shared/color-engine";
import { pickerAccept } from "./android-app";
import { bindBackdropDismiss, markBackdropOpened } from "./backdrop";
import { $ } from "./dom";
import { icon } from "./icons";
import { playSheet, revealParent, studioSample, switchStudioPanel } from "./choreography";
import { bindHoldPreview } from "./audition";
import { PREVIEW_CARDS, PREVIEW_SPACING } from "./score";
import { SFX_CUES, type Fx, type SfxCue } from "./fx";
import { currentAvatarTheme, refreshAgentAvatars } from "./avatars";
import { defaultTimbre, themeCues, timbres, type CueMap, type Timbre } from "./sound-bank";
import { t, getLocale } from "./i18n";
import { variationsFor } from "./variants";
import { findSurface } from "./surfaces";
import { defaultVoice, voiceRoles, takesFor, type Line, type VoiceRole } from "./studio-voice";
import { materialSwatch } from "./material-swatch";
import { fields, settings, applyTypeOptions, parseTypeOptions, type TypeOption, type TypeOptions } from "./type-options";
import { fitCard } from "./card-view";
import { typesetCard } from "./typography";

type Tint = "bg" | "selection" | "cta";
type Value = "amount" | "x" | "y";
interface Appearance extends Partial<Record<Tint, string>>, Record<Value, number>, TypeOptions {
  photo?: Blob;
  variant?: string;
  sound?: Timbre;
  voice?: VoiceRole;
  sounds?: CueMap;
  level?: number;
  haptics?: boolean;
}
const DB = "swipedeck-appearance";
const PHOTO_MAX = 24 * 1024 * 1024;

export function readableInk(background: string): string {
  return contrastRatio("#000000", background) > contrastRatio("#FFFFFF", background) ? "#000000" : "#FFFFFF";
}

export function appearanceFrom(value: unknown): Appearance {
  const data = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const bounded = (name: Value, low: number, high: number, fallback: number) => {
    const n = data[name];
    return typeof n === "number" && Number.isFinite(n) ? Math.max(low, Math.min(high, Math.round(n))) : fallback;
  };
  const result: Appearance = { ...parseTypeOptions(data), amount: bounded("amount", 10, 85, 52), x: bounded("x", 0, 100, 50), y: bounded("y", 0, 100, 50) };
  for (const name of ["bg", "selection", "cta"] as const) {
    const hex = parseStrictHex(data[name]);
    if (hex) result[name] = hex;
  }
  // A deliberately quiet former selection must not inherit the louder MC.
  if (data.voice === "booth") result.voice = "off";
  else if (voiceRoles.some((role) => role === data.voice)) result.voice = data.voice as VoiceRole;
  if (timbres.some((value) => value === data.sound)) result.sound = data.sound as Timbre;
  if (data.sounds && typeof data.sounds === "object") {
    const cues: CueMap = {};
    for (const name of SFX_CUES) {
      const v = (data.sounds as Record<string, unknown>)[name];
      if (v === "off" || timbres.some(bank => bank === v)) cues[name] = v as Timbre | "off";
    }
    if (Object.keys(cues).length) result.sounds = cues;
  }
  if (typeof data.level === "number" && Number.isFinite(data.level)) result.level = Math.max(0, Math.min(100, Math.round(data.level)));
  if (typeof data.haptics === "boolean") result.haptics = data.haptics;
  if (typeof data.variant === "string" && data.variant.length <= 30) result.variant = data.variant;
  if (data.photo instanceof Blob && data.photo.size > 0 && data.photo.size <= PHOTO_MAX &&
      /^image\/(png|jpeg|webp|avif)$/.test(data.photo.type)) result.photo = data.photo;
  return result;
}

export function cloneAppearance(a: Appearance): Appearance {
  const copy: Appearance = { ...a };
  if (a.sounds) copy.sounds = { ...a.sounds };
  return copy;
}

function edited(a: Appearance): boolean {
  return !!(a.photo || a.bg || a.selection || a.cta || fields.some((k) => a[k]) ||
    a.sound || a.sounds || a.voice || a.level !== undefined || a.haptics !== undefined);
}

function persist(key: string, value?: Appearance): Promise<Appearance> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("themes");
    request.onerror = request.onblocked = () => reject(new Error("Appearance storage unavailable"));
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("themes", value ? "readwrite" : "readonly");
      const table = tx.objectStore("themes");
      const op = !value ? table.get(key) : edited(value)
        ? table.put(value, key) : table.delete(key);
      tx.oncomplete = () => { db.close(); resolve(appearanceFrom(value ?? op.result)); };
      tx.onabort = () => { db.close(); reject(new Error("Appearance transaction failed")); };
    };
  });
}

export function initThemeEditor(fx: Fx): void {
  const root = document.documentElement;
  const body = document.body;
  const dialog = $("themeEditor") as HTMLDialogElement;
  const photo = $("photoInput") as HTMLInputElement;
  photo.accept = pickerAccept(photo.accept);
  const save = $("themeSave") as HTMLButtonElement;
  const status = $("themeStatus");
  const bank = $("effectBank") as HTMLSelectElement;
  const voice = $("voiceRole") as HTMLSelectElement;
  const line = $("voiceSample") as HTMLSelectElement;
  const listen = $("voiceListen") as HTMLButtonElement;
  let nextPreview = 0;
  const rack = () => takesFor(draft.voice ?? defaultVoice(root.dataset.design), line.value as Line);
  const showTake = (n: number) => {
    const clips = rack();
    const take = clips[n];
    $("voiceCaption").textContent = take ? (take.effect ? "SE  ·  " + (getLocale() === "en" ? take.en : take.text) : take.text) : "";
    $("voiceIndex").textContent = take ? (n + 1) + " / " + clips.length : "";
  };
  const resetTake = () => {
    nextPreview = 0;
    showTake(0);
  };
  const volume = $("effectLevel") as HTMLInputElement;
  const haptics = $("effectHaptic") as HTMLInputElement;
  const pickers = Array.from(dialog.querySelectorAll<HTMLInputElement>("[data-tint]"));
  const options = Array.from(dialog.querySelectorAll<HTMLSelectElement>("[data-appearance]"));
  const sliders = Array.from(dialog.querySelectorAll<HTMLInputElement>("[data-position]"));
  const currentKey = () => root.dataset.design ?? "standard-" + root.dataset.scheme + "-" + root.dataset.mode;
  let key = "";
  let saved = appearanceFrom(null);
  let draft = cloneAppearance(saved);
  let blob: Blob | undefined;
  let url = "";
  let generation = 0;
  let imageRequest = 0;
  let storing = false;
  let savedTimer = 0;
  let load = Promise.resolve();

  let typeState = "";
  const soundName = (name: Timbre) => name === "original" ? t("studio.original") : name[0]!.toUpperCase() + name.slice(1);
  function paint(a: Appearance) {
    const previousIconTheme = currentAvatarTheme();
    const signature = JSON.stringify([key, ...fields.map(k => a[k])]);
    if (typeState !== signature) {
      applyTypeOptions(a);
      typeState = signature;
      const card = $("card");
      if (!card.hidden) requestAnimationFrame(() => {
        if (card.hidden || card.dataset.exiting || typeState !== signature) return;
        typesetCard(card, () => fitCard(card));
        fitCard(card);
      });
    }
    const set = (name: string, val?: string) => val ? body.style.setProperty("--personal-" + name, val) : body.style.removeProperty("--personal-" + name);
    for (const name of ["bg","selection","cta"] as const) {
      body.toggleAttribute("data-own-" + name, !!a[name]);
      set(name, a[name]);
      set(name + "-ink", a[name] ? readableInk(a[name]) : undefined);
    }
    const preset = variationsFor(root.dataset.design).find(v => v.name === a.variant);
    if (preset) body.dataset.variant = preset.name;
    else delete body.dataset.variant;
    const exact = preset && a.cta === preset.cta && a.selection === preset.selection && a.bg === preset.bg;
    const named = exact ? preset.name : null;
    $("currentVariation").textContent = named ?? (a.bg || a.selection || a.cta ? "Custom" : t("studio.default"));
    set("light", preset?.light);
    set("ink",preset?.ink);
    set("paper",preset?.paper);
    set("accent",preset?.accent);
    if (preset) for (const role of ["selection","cta"] as const) {
      const fill = a[role] ?? preset[role];
      const candidates = [preset.ink, preset.paper, preset.bg, readableInk(fill)];
      set(role + "-ink", candidates.find(color => contrastRatio(fill, color) >= 5) ?? readableInk(fill));
    }
    for (const b of dialog.querySelectorAll<HTMLButtonElement>("[data-variant-id]")) {
      b.setAttribute("aria-pressed", String(b.dataset.variantId === (named ?? (a.bg || a.selection || a.cta ? null : ""))));
    }
    for (const el of pickers) {
      const role = el.dataset.tint as Tint;
      const value = a[role] ?? el.value;
      el.closest("label")?.style.setProperty("--tint", value);
    }
    if (a.photo !== blob) {
      if (url) URL.revokeObjectURL(url);
      blob = a.photo;
      url = blob ? URL.createObjectURL(blob) : "";
    }
    body.toggleAttribute("data-own-photo", !!url);
    set("photo", url ? 'url("' + url + '")' : undefined);
    set("position", url ? a.x + "% " + a.y + "%" : undefined);
    set("amount", url ? String(a.amount / 100) : undefined);
    const base = a.bg ?? getComputedStyle(root).getPropertyValue("--canvas").trim();
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", base);
    const dark = readableInk(parseStrictHex(base) ?? "#111111") === "#FFFFFF";
    set("wash", dark ? "#071016" : "#FAFAFA");
    body.toggleAttribute("data-own-dark", dark);
    if (currentAvatarTheme() !== previousIconTheme) refreshAgentAvatars();
    try {
      (window as Window & {SwipedeckAndroid?:{setThemeMode?:(dark:boolean)=>void}})
        .SwipedeckAndroid?.setThemeMode?.(a.bg ? dark : root.dataset.mode === "dark");
    } catch { /* optional host */ }
    $("themeReset").toggleAttribute("disabled", !edited(a));
    const role = a.voice ?? defaultVoice(root.dataset.design);
    fx.setVoice(role);
    voice.value = a.voice ?? "";
    const baseRole = defaultVoice(root.dataset.design);
    voice.options[0]!.textContent = t("studio.default") + " · " + (baseRole === "off" ? t("studio.off") : "MC + SE");
    $("voicePlayer").hidden = role === "off";
    bank.value = a.sound ?? "";
    for (const button of dialog.querySelectorAll<HTMLButtonElement>("[data-bank]")) {
      button.setAttribute("aria-pressed", String(button.dataset.bank === bank.value));
    }
    const fixedMotion = a.motion === "off" || a.motion === "quiet" || matchMedia("(prefers-reduced-motion: reduce)").matches;
    const setting = options.find(input => input.dataset.appearance === "tempo");
    if (setting) setting.disabled = fixedMotion;
    $("previewMotion").toggleAttribute("disabled", a.motion === "off" || matchMedia("(prefers-reduced-motion: reduce)").matches);
    const level = a.level ?? (root.dataset.design ? 74 : 100);
    volume.value = String(level);
    $("effectValue").textContent = level + "%";
    $("activeBank").textContent = soundName(a.sound ?? defaultTimbre(root.dataset.design));
    $("activeLevel").textContent = level + "%";
    for (const menu of dialog.querySelectorAll<HTMLSelectElement>("[data-cue]")) {
      const id = menu.dataset.cue as SfxCue;
      const inheritance = a.sound ?? themeCues(root.dataset.design)[id] ?? defaultTimbre(root.dataset.design);
      menu.options[0]!.textContent = t("studio.inherit") + " · " + (inheritance === "off" ? t("studio.off") : soundName(inheritance));
      menu.value = a.sounds?.[id] ?? "";
    }
    haptics.checked = a.haptics ?? true;
    $("clearCueOverrides").toggleAttribute("disabled", !a.sounds);
    fx.configure(a.sound ?? defaultTimbre(root.dataset.design), level, haptics.checked,
      a.sound ? a.sounds : { ...themeCues(root.dataset.design), ...a.sounds });
    $("photoAdjust").hidden = $("photoRemove").hidden = !a.photo;
    for (const slider of sliders) {
      const value = a[slider.dataset.position as Value];
      slider.value = String(value);
      slider.nextElementSibling!.textContent = value + "%";
    }
  }

  function variationsMenu() {
    const menu = $("themeVariations");
    menu.replaceChildren();
    const palette = variationsFor(root.dataset.design);
    for (const p of [null, ...palette]) {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.variantId = p?.name ?? "";
      b.title = p?.name ?? t("studio.default");
      b.setAttribute("aria-label", b.title);
      b.append(materialSwatch(findSurface(root.dataset.design)?.id ?? "standard", p));
      b.addEventListener("click", () => {
        // Keep the current type, motion and photograph.
        if (p) {
          draft.bg = p.bg;
          draft.selection = p.selection;
          draft.cta = p.cta;
          draft.variant = p.name;
        } else {
          delete draft.bg;
          delete draft.selection;
          delete draft.cta;
          delete draft.variant;
        }
        fill();
        markUnsaved();
      });
      menu.append(b);
    }
  }

  let sequence = 0;
  const playButton = $("auditionSequence");
  const runButton = $("auditionRun");
  const lights = Array.from(runButton.querySelectorAll("i"));
  const runLabel = runButton.querySelector<HTMLElement>("[data-i18n]")!;
  const resetPress = bindHoldPreview($("testHold") as HTMLButtonElement, fx, canPreview);
  function canPreview() {
    stopSequence();
    if (!fx.soundOn || !Number(volume.value)) {
      message(t(fx.soundOn ? "studio.low" : "studio.muted"));
      return false;
    }
    void fx.preload();
    return true;
  }
  $("playPair").addEventListener("click", () => { if (canPreview()) void fx.previewPair(); });
  function stopSequence() {
    resetPress();
    ++sequence;
    runButton.setAttribute("aria-pressed", "false");
    runLabel.textContent = t("studio.combo");
    lights.forEach(light=>light.removeAttribute("data-on"));
    playButton.setAttribute("aria-pressed", "false");
    playButton.querySelector("span")!.textContent = t("studio.sequence");
    fx.cancelPreview();
  }
  function playSingle(cue: SfxCue) {
    stopSequence();
    if (!fx.soundOn) return message(t("studio.muted"));
    if (!Number(volume.value)) return message(t("studio.low"));
    if ((draft.sounds?.[cue] ?? (draft.sound ? draft.sound : themeCues(root.dataset.design)[cue])) === "off") return message(t("studio.off"));
    void fx.preview(cue);
  }
  runButton.addEventListener("click", async () => {
    if (runButton.getAttribute("aria-pressed") === "true") return stopSequence();
    if (!canPreview()) return;
    const id = sequence;
    runButton.setAttribute("aria-pressed","true");
    runLabel.textContent = t("studio.stop");
    const started = await fx.previewRun();
    if (sequence !== id) return;
    if (!started) {
      stopSequence();
      message(t(draft.sounds?.slam === "off" ? "studio.off" : "studio.previewError"));
      return;
    }
    for (let i = 0; i < PREVIEW_CARDS; i++) {
      window.setTimeout(() => {
        if (id === sequence) lights[i]?.setAttribute("data-on", "");
      },i*PREVIEW_SPACING*1000);
    }
    window.setTimeout(() => {
      if (id === sequence) stopSequence();
    },PREVIEW_CARDS*PREVIEW_SPACING*1000);
  });
  playButton.addEventListener("click", async () => {
    const running = playButton.getAttribute("aria-pressed") === "true";
    stopSequence();
    if (running) return;
    if (!fx.soundOn) return message(t("studio.muted"));
    if (!Number(volume.value)) return message(t("studio.low"));
    const id = sequence;
    playButton.setAttribute("aria-pressed", "true");
    playButton.querySelector("span")!.textContent = t("studio.stop");
    for (const [cue, delay] of [["tick", 230],["tick", 325],["hold-loop",1150],["undo",440],["clear",950]] as const) {
      if (sequence !== id || !dialog.open) return;
      if (cue === "hold-loop") await fx.previewPair();
      else if (draft.sounds?.[cue] !== "off") await fx.preview(cue);
      else continue;
      if (sequence !== id) return;
      await new Promise<void>((done) => window.setTimeout(done, delay));
    }
    if (sequence === id) stopSequence();
  });
  $("clearCueOverrides").addEventListener("click", () => {
    stopSequence();
    delete draft.sounds;
    setSoundControls();
    changed();
  });

  function setSoundControls() {
    const base = defaultTimbre(root.dataset.design);
    bank.replaceChildren(new Option(t("studio.default") + " · " + soundName(base), ""));
    for (const name of timbres) bank.append(new Option(soundName(name), name));
    const grid = $("soundBanks");
    grid.replaceChildren();
    for (const value of ["", "original", ...timbres.filter(name => name !== "original")] as const) {
      const key = document.createElement("button");
      key.type = "button";
      key.dataset.bank = value;
      const name = value ? soundName(value) : t("studio.default");
      const detail = document.createElement("span");
      detail.textContent = name;
      key.append(detail);
      if (!value) {
        const automatic = document.createElement("small");
        automatic.textContent = soundName(base);
        key.append(automatic);
      }
      key.append(icon("check"));
      key.addEventListener("click", () => {
        if (bank.value === value) { playSingle("slam"); return; }
        bank.value = value;
        bank.dispatchEvent(new Event("change"));
      });
      grid.append(key);
    }
    const container = $("cueOverrides");
    container.replaceChildren();
    for (const cue of SFX_CUES) {
      const row = document.createElement("div");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = t("studio." + (cue === "hold-loop" ? "hold" : cue));
      button.prepend(icon("sound"));
      button.addEventListener("click", (event) => {
        event.preventDefault();
        playSingle(cue);
      });
      const select = document.createElement("select");
      select.dataset.cue = cue;
      select.setAttribute("aria-label", button.textContent);
      select.append(new Option(t("studio.inherit"), ""));
      for (const name of timbres) select.append(new Option(soundName(name), name));
      select.append(new Option(t("studio.off"), "off"));
      select.value = draft.sounds?.[cue] ?? "";
      select.addEventListener("change", () => {
        stopSequence();
        const overrides = { ...draft.sounds };
        const choice = select.value;
        if (choice === "off" || timbres.some(b => b === choice)) overrides[cue] = choice as Timbre | "off";
        else delete overrides[cue];
        draft.sounds = Object.keys(overrides).length ? overrides : undefined;
        changed();
        if (choice !== "off") playSingle(cue);
      });
      row.append(button,select);
      container.appendChild(row);
    }
  }

  function fill() {
    setSoundControls();
    const css = getComputedStyle(root);
    for (const select of options) {
      const field = select.dataset.appearance as TypeOption;
      const choices = Object.entries(settings[field]);
      select.replaceChildren(new Option(t(field === "logo" ? "studio.logoAuto" : "studio.default"), ""));
      for (const [id, name] of choices) {
        const label = typeof name === "string" ? name : name[getLocale() === "ja" ? 0 : 1];
        select.appendChild(new Option(field === "logo" && id !== "symbol" ? t("studio.withLogo", { name: label }) : label, id));
      }
      select.value = draft[field] ?? "";
    }
    for (const picker of pickers) {
      const field = picker.dataset.tint as Tint;
      const name = { bg: "--canvas", selection: "--selection", cta: "--cta-bg" }[field];
      picker.value = draft[field] ?? parseStrictHex(css.getPropertyValue(name).trim()) ?? "#67696E";
    }
    paint(draft);
  }

  function loadAppearance() {
    if (key === currentKey()) return;
    const seq = ++generation;
    key = currentKey();
    // Local review links are temporary. A link never writes to IndexedDB.
    const params = new URLSearchParams(location.search);
    const review = params.get("theme") === key ? variationsFor(key).find(v => v.name === params.get("variant")) : undefined;
    const preview = (base: Appearance): Appearance => review
      ? { ...base, bg: review.bg, selection: review.selection, cta: review.cta, variant: review.name }
      : base;
    saved = preview(appearanceFrom(null));
    draft = cloneAppearance(saved);
    paint(saved);
    load = persist(key).then((data) => {
      if (generation === seq) {
        saved = preview(data);
        if (!dialog.open) {
          draft = cloneAppearance(saved);
          paint(saved);
        }
      }
    }).catch(() => { /* still allow a preview in restricted browsers */ });
  }
  window.addEventListener("swipedeck:prefs", loadAppearance);
  document.addEventListener("swipedeck:locale", () => {
    if (dialog.open) {
      fill();
      showTake(nextPreview);
    } else {
      paint(saved);
    }
  });
  loadAppearance();

  type StatusState = "" | "unsaved" | "saved" | "info" | "error";
  const SAVED_FEEDBACK_MS = 1900;
  const clearSavedTimer = () => {
    if (savedTimer) {
      window.clearTimeout(savedTimer);
      savedTimer = 0;
    }
  };
  const setStatus = (text = "", state: StatusState = text ? "info" : "") => {
    clearSavedTimer();
    status.replaceChildren();
    if (!text) {
      delete status.dataset.state;
      status.hidden = true;
      delete save.dataset.state;
      return;
    }
    status.dataset.state = state;
    const pill = document.createElement("span");
    pill.className = "te-status-pill";
    if (state === "saved") {
      const mark = document.createElement("span");
      mark.className = "te-status-icon";
      mark.setAttribute("aria-hidden", "true");
      mark.append(icon("check"));
      pill.append(mark);
    } else if (state === "unsaved") {
      const dot = document.createElement("span");
      dot.className = "te-status-dot";
      dot.setAttribute("aria-hidden", "true");
      pill.append(dot);
    }
    const label = document.createElement("span");
    label.className = "te-status-text";
    label.textContent = text;
    pill.append(label);
    status.append(pill);
    status.hidden = false;
    if (state === "saved" || state === "unsaved") save.dataset.state = state;
    else delete save.dataset.state;
  };
  const message = (text = "") => setStatus(text, text ? "info" : "");
  const markUnsaved = () => setStatus(t("studio.unsaved"), "unsaved");
  const showSaved = () => {
    setStatus(t("studio.saved"), "saved");
    savedTimer = window.setTimeout(() => {
      savedTimer = 0;
      if (status.dataset.state === "saved") setStatus();
    }, SAVED_FEEDBACK_MS);
  };
  const tabs = Array.from(dialog.querySelectorAll<HTMLButtonElement>("[data-panel]"));
  const pane = dialog.querySelector<HTMLElement>(".te-controls")!;
  let invoker: HTMLElement = document.querySelector<HTMLElement>('[data-studio="visual"]')!;
  function choosePanel(active: string) {
    if (storing) return;
    stopSequence();
    if (status.dataset.state && status.dataset.state !== "unsaved") setStatus();
    const previous = tabs.findIndex(t => t.dataset.panel === dialog.dataset.panelId);
    const index = tabs.findIndex(t => t.dataset.panel === active);
    const prior = dialog.open ? pane.offsetHeight : 0;
    for (const a of pane.getAnimations?.() ?? []) a.cancel();
    dialog.dataset.panelId = active;
    dialog.style.setProperty("--current-panel", String(index));
    for (const tab of tabs) {
      const show = tab.dataset.panel === active;
      tab.setAttribute("aria-selected", String(show));
      tab.tabIndex = show ? 0 : -1;
      $("edit-" + tab.dataset.panel).hidden = !show;
    }
    pane.scrollTop = 0;
    switchStudioPanel(pane, prior, Math.sign(index-previous));
  }
  tabs.forEach((tab,index) => {
    tab.addEventListener("click", () => choosePanel(tab.dataset.panel!));
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const pos = event.key === "Home" ? 0 : event.key === "End" ? tabs.length-1 :
        (index + (event.key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length;
      tabs[pos]!.focus();
      tabs[pos]!.click();
    });
  });
  async function openEditor(source: HTMLElement) {
    await load;
    if (dialog.open || $("settingsBackdrop").hidden) return;
    draft = cloneAppearance(saved);
    variationsMenu();
    fill();
    setStatus();
    invoker = source;
    $("themeEditorTitle").textContent = $("themeChoiceName").textContent;
    $("themeEditorTitle").dataset.logo = root.dataset.design ?? "standard";
    body.classList.add("tuning");
    pane.querySelectorAll("details").forEach((d) => { d.open = false; });
    resetTake();
    choosePanel(source.dataset.studio ?? "visual");
    showDialog(dialog);
    playSheet(dialog);
    markBackdropOpened(dialog);
  }
  for (const source of document.querySelectorAll<HTMLElement>("[data-studio]")) {
    source.setAttribute("aria-haspopup","dialog");
    source.setAttribute("aria-controls","themeEditor");
    source.addEventListener("click", () => void openEditor(source));
  }
  const changed = () => { paint(draft); markUnsaved(); };
  bank.addEventListener("change", () => {
    draft.sound = timbres.find((name) => name === bank.value);
    changed();
    playSingle("slam");
  });
  volume.addEventListener("input", () => { draft.level = Number(volume.value); changed(); });
  volume.addEventListener("change", () => playSingle("slam"));
  line.addEventListener("change", () => {
    fx.cancelPreview();
    resetTake();
  });
  voice.addEventListener("change", () => {
    if (!voice.value) delete draft.voice;
    else draft.voice = voice.value as VoiceRole;
    changed();
    resetTake();
  });
  listen.addEventListener("click", () => {
    if (!fx.soundOn || !Number(volume.value)) { message(t("studio.muted")); return; }
    fx.cancelPreview();
    const cue = line.value as Line;
    showTake(nextPreview);
    fx.say(cue, {preview: nextPreview});
    nextPreview = (nextPreview + 1) % rack().length;
  });
  haptics.addEventListener("change", () => {
    draft.haptics = haptics.checked;
    changed();
    if (haptics.checked) fx.vibrate(12);
  });
  for (const cue of dialog.querySelectorAll<HTMLButtonElement>("[data-listen]")) {
    cue.addEventListener("click", () => {
      playSingle(cue.dataset.listen as SfxCue);
    });
  }
  $("previewMotion").addEventListener("click", () => studioSample($("previewMotion")));
  for (const select of options) select.addEventListener("change", () => {
    const field = select.dataset.appearance as TypeOption;
    if (Object.hasOwn(settings[field], select.value)) draft[field] = select.value;
    else delete draft[field];
    changed();
    if (field === "motion" || field === "tempo") studioSample($("previewMotion"));
  });
  for (const field of pickers) field.addEventListener("input", () => {
    const color = parseStrictHex(field.value);
    if (color) {
      if (field.dataset.tint === "bg") delete draft.variant;
      draft[field.dataset.tint as Tint] = color;
      changed();
    }
  });
  for (const slider of sliders) slider.addEventListener("input", () => {
    draft[slider.dataset.position as Value] = slider.valueAsNumber;
    changed();
  });
  $("photoChoose").addEventListener("click", () => photo.click());
  photo.addEventListener("change", async () => {
    const file = photo.files?.[0];
    photo.value = "";
    if (!file || !dialog.open) return;
    const seq = ++imageRequest;
    save.disabled = false;
    if (file.size > PHOTO_MAX) return message(t("studio.large"));
    if (!appearanceFrom({ photo: file }).photo) return message(t("studio.invalid"));
    const probe = new Image();
    const src = URL.createObjectURL(file);
    save.disabled = true;
    try {
      probe.src = src;
      await probe.decode();
      if (!dialog.open || seq !== imageRequest) return;
      if (!probe.naturalWidth || !probe.naturalHeight) throw new Error("Image not decoded");
      // A slice is a Blob without File.name or lastModified. Keep the source untouched.
      draft.photo = file.slice(0, file.size, file.type);
      changed();
    } catch {
      if (seq === imageRequest) message(t("studio.invalid"));
    } finally {
      URL.revokeObjectURL(src);
      if (seq === imageRequest && !storing) save.disabled = false;
    }
  });
  $("photoRemove").addEventListener("click", () => {
    imageRequest++;
    save.disabled = false;
    delete draft.photo;
    changed();
  });
  $("themeReset").addEventListener("click", () => {
    if (storing) return;
    imageRequest++;
    save.disabled = false;
    stopSequence();
    draft = appearanceFrom(null);
    fill();
    markUnsaved();
  });
  const cancel = () => { if (!storing) dialog.close(); };
  $("themeCancel").addEventListener("click", cancel);
  bindBackdropDismiss(dialog, cancel);
  dialog.addEventListener("cancel", (event) => { if (storing) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    imageRequest++;
    setStatus();
    stopSequence();
    save.disabled = false;
    body.classList.remove("tuning");
    draft = cloneAppearance(saved);
    paint(saved);
    if (!$("settingsBackdrop").hidden) { invoker.focus({ preventScroll: true }); revealParent(); }
  });
  save.addEventListener("click", async () => {
    if (storing || save.disabled) return;
    stopSequence();
    clearSavedTimer();
    save.disabled = storing = true;
    const controls = dialog.querySelector<HTMLElement>(".te-controls")!;
    controls.inert = true;
    const saveKey = key;
    const snapshot = cloneAppearance(draft);
    try {
      const persisted = await persist(saveKey, snapshot);
      if (key !== saveKey) return;
      saved = cloneAppearance(persisted);
      draft = cloneAppearance(saved);
      paint(draft);
      const url = new URL(location.href);
      if (url.searchParams.has("variant")) {
        url.searchParams.delete("variant");
        history.replaceState(history.state, "", url);
      }
      showSaved();
    } catch {
      setStatus(t("studio.failed"), "error");
    } finally {
      save.disabled = storing = false;
      controls.inert = false;
      if (dialog.open && (!document.activeElement || !dialog.contains(document.activeElement))) {
        save.focus({ preventScroll: true });
      }
    }
  });
}
