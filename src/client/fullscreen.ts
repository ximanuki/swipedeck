// Fullscreen multimedia inspection modal: unlimited (1..N) photo / SVG / video / audio viewer,
// edge-to-edge #050507, 90° auto-rotation for landscape images/SVGs on portrait screens,
// pinch-zoom transform layer, filmstrip jump bar, interactive video & hardware-instrument audio players,
// and strict media-lifecycle cleanup on slide change / close.

import { resolveDownloadTarget, type ResolvedDownloadTarget } from "../shared/media-download";
import type { Card, ChoiceOption, Direction, MediaAsset, MediaKind } from "../shared/types";
import { showCopyToast } from "./clipboard";
import { clampComparePct, comparableImages, createComparePairBar, createCompareSlider, resetCompareDrag, resolveComparePair } from "./compare-slider";
import { t } from "./i18n";
import { isAndroidApp } from "./android-app";
import {
  afterVisible,
  ANDROID_BUSY_RELEASE_MS,
  type MediaFailReason,
  resolveAssetMime,
  resolveShareMode,
  saveMediaAsset,
  shareMediaAsset,
} from "./media-actions";

/** Landscape visual media (aspect > 1.25) on a portrait viewport is rotated 90° to fill the screen. */
export const ROTATE_ASPECT = 1.25;

export function shouldRotate(aspect: number, vw: number, vh: number): boolean {
  return aspect > ROTATE_ASPECT && vh > vw;
}

/** Area of the media box once rotated to fill a portrait viewport (bounding box = viewport). */
export function rotatedFillArea(vw: number, vh: number): number {
  return vw * vh;
}

export function formatMediaTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function mediaKindLabel(kind: MediaKind): string {
  switch (kind) {
    case "image":
      return t("fullscreen.kind.image");
    case "svg":
    case "animated-svg":
      return "SVG";
    case "video":
      return t("fullscreen.kind.video");
    case "audio":
      return t("fullscreen.kind.audio");
    case "pdf":
      return t("fullscreen.kind.pdf");
    default:
      return t("fullscreen.kind.file");
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag: string, attrs: Record<string, string>): SVGElement {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

export function mediaIconSvg(
  kind:
    | "play"
    | "pause"
    | "vol-on"
    | "vol-off"
    | "video"
    | "audio"
    | "image"
    | "file"
    | "back10"
    | "fwd10"
    | "fs-enter"
    | "fs-exit"
    | "hud-hide"
    | "hud-show"
    | "download"
    | "share",
  size = 16,
): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  switch (kind) {
    case "play":
      svg.appendChild(svgEl("polygon", { points: "7 4 20 12 7 20 7 4", fill: "currentColor", stroke: "none" }));
      break;
    case "pause":
      svg.appendChild(svgEl("rect", { x: "6", y: "4", width: "4", height: "16", rx: "1", fill: "currentColor", stroke: "none" }));
      svg.appendChild(svgEl("rect", { x: "14", y: "4", width: "4", height: "16", rx: "1", fill: "currentColor", stroke: "none" }));
      break;
    case "vol-on":
      svg.appendChild(svgEl("polygon", { points: "11 5 6 9 2 9 2 15 6 15 11 19 11 5" }));
      svg.appendChild(svgEl("path", { d: "M15.54 8.46a5 5 0 0 1 0 7.07" }));
      svg.appendChild(svgEl("path", { d: "M19.07 4.93a10 10 0 0 1 0 14.14" }));
      break;
    case "vol-off":
      svg.appendChild(svgEl("polygon", { points: "11 5 6 9 2 9 2 15 6 15 11 19 11 5" }));
      svg.appendChild(svgEl("line", { x1: "23", y1: "9", x2: "17", y2: "15" }));
      svg.appendChild(svgEl("line", { x1: "17", y1: "9", x2: "23", y2: "15" }));
      break;
    case "video":
      svg.appendChild(svgEl("rect", { x: "2", y: "5", width: "15", height: "14", rx: "2" }));
      svg.appendChild(svgEl("polygon", { points: "17 9 22 6 22 18 17 15 17 9" }));
      break;
    case "audio":
      svg.appendChild(svgEl("line", { x1: "4", y1: "10", x2: "4", y2: "14" }));
      svg.appendChild(svgEl("line", { x1: "8", y1: "7", x2: "8", y2: "17" }));
      svg.appendChild(svgEl("line", { x1: "12", y1: "4", x2: "12", y2: "20" }));
      svg.appendChild(svgEl("line", { x1: "16", y1: "8", x2: "16", y2: "16" }));
      svg.appendChild(svgEl("line", { x1: "20", y1: "10", x2: "20", y2: "14" }));
      break;
    case "image":
      svg.appendChild(svgEl("rect", { x: "3", y: "4", width: "18", height: "16", rx: "2" }));
      svg.appendChild(svgEl("circle", { cx: "8.5", cy: "9.5", r: "1.5" }));
      svg.appendChild(svgEl("polyline", { points: "21 15 16 10 5 20" }));
      break;
    case "back10":
      svg.appendChild(svgEl("polyline", { points: "11 17 6 12 11 7" }));
      svg.appendChild(svgEl("polyline", { points: "18 17 13 12 18 7" }));
      break;
    case "fwd10":
      svg.appendChild(svgEl("polyline", { points: "13 17 18 12 13 7" }));
      svg.appendChild(svgEl("polyline", { points: "6 17 11 12 6 7" }));
      break;
    case "fs-enter":
      svg.appendChild(svgEl("polyline", { points: "15 3 21 3 21 9" }));
      svg.appendChild(svgEl("polyline", { points: "9 21 3 21 3 15" }));
      svg.appendChild(svgEl("line", { x1: "21", y1: "3", x2: "14", y2: "10" }));
      svg.appendChild(svgEl("line", { x1: "3", y1: "21", x2: "10", y2: "14" }));
      break;
    case "fs-exit":
      svg.appendChild(svgEl("polyline", { points: "4 14 10 14 10 20" }));
      svg.appendChild(svgEl("polyline", { points: "20 10 14 10 14 4" }));
      svg.appendChild(svgEl("line", { x1: "14", y1: "10", x2: "21", y2: "3" }));
      svg.appendChild(svgEl("line", { x1: "3", y1: "21", x2: "10", y2: "14" }));
      break;
    case "hud-hide":
      svg.appendChild(svgEl("path", { d: "M9.88 9.88a3 3 0 1 0 4.24 4.24" }));
      svg.appendChild(svgEl("path", { d: "M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" }));
      svg.appendChild(svgEl("path", { d: "M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" }));
      svg.appendChild(svgEl("line", { x1: "2", y1: "2", x2: "22", y2: "22" }));
      break;
    case "hud-show":
      svg.appendChild(svgEl("path", { d: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" }));
      svg.appendChild(svgEl("circle", { cx: "12", cy: "12", r: "3" }));
      break;
    case "download":
      svg.appendChild(svgEl("path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }));
      svg.appendChild(svgEl("polyline", { points: "7 10 12 15 17 10" }));
      svg.appendChild(svgEl("line", { x1: "12", y1: "15", x2: "12", y2: "3" }));
      break;
    case "share":
      svg.appendChild(svgEl("circle", { cx: "18", cy: "5", r: "3" }));
      svg.appendChild(svgEl("circle", { cx: "6", cy: "12", r: "3" }));
      svg.appendChild(svgEl("circle", { cx: "18", cy: "19", r: "3" }));
      svg.appendChild(svgEl("line", { x1: "8.59", y1: "13.51", x2: "15.42", y2: "17.49" }));
      svg.appendChild(svgEl("line", { x1: "15.41", y1: "6.51", x2: "8.59", y2: "10.49" }));
      break;
    default:
      svg.appendChild(svgEl("path", { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" }));
      svg.appendChild(svgEl("polyline", { points: "14 2 14 8 20 8" }));
      break;
  }
  return svg;
}

function isolateControlEvents(el: HTMLElement): void {
  const stop = (e: Event) => e.stopPropagation();
  el.addEventListener("pointerdown", stop);
  el.addEventListener("pointermove", stop);
  el.addEventListener("pointerup", stop);
  el.addEventListener("touchstart", stop, { passive: true });
  el.addEventListener("click", stop);
}

interface FullscreenDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface FullscreenHTMLElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

export function getNativeFullscreenElement(): Element | null {
  const doc = document as FullscreenDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

export function isNativeFullscreenSupported(el: HTMLElement): boolean {
  const doc = document as FullscreenDocument;
  if (doc.fullscreenEnabled === false || doc.webkitFullscreenEnabled === false) return false;
  const target = el as FullscreenHTMLElement;
  return typeof target.requestFullscreen === "function" || typeof target.webkitRequestFullscreen === "function";
}

function buildInteractiveVideo(
  asset: MediaAsset,
  onAspect?: (aspect: number) => void,
  opts?: { onToggleFullscreen?: () => void; isFullscreen?: () => boolean },
): HTMLElement {
  const shell = document.createElement("div");
  shell.className = "fs-video-shell";
  shell.setAttribute("data-testid", "fs-video-player");

  const video = document.createElement("video");
  video.className = "fs-video";
  video.src = asset.url!;
  video.playsInline = true;
  video.preload = "metadata";
  video.setAttribute("aria-label", asset.name);
  video.addEventListener("loadedmetadata", () => {
    if (video.videoWidth && video.videoHeight) onAspect?.(video.videoWidth / video.videoHeight);
    syncTime();
  });

  const controls = document.createElement("div");
  controls.className = "mv-controls";
  isolateControlEvents(controls);

  const playBtn = document.createElement("button");
  playBtn.type = "button";
  playBtn.className = "mv-btn mv-play";
  playBtn.setAttribute("data-testid", "fs-video-play");
  playBtn.dataset.playing = "false";
  playBtn.setAttribute("aria-label", t("fullscreen.playVideo"));
  playBtn.appendChild(mediaIconSvg("play", 15));

  const timeEl = document.createElement("span");
  timeEl.className = "mv-time";
  timeEl.setAttribute("data-testid", "fs-video-time");
  timeEl.textContent = "00:00 / 00:00";

  const seek = document.createElement("input");
  seek.type = "range";
  seek.className = "mv-seek";
  seek.min = "0";
  seek.max = "1000";
  seek.value = "0";
  seek.setAttribute("data-testid", "fs-video-seek");
  seek.setAttribute("aria-label", t("fullscreen.videoPosition"));

  const rates = [1, 1.5, 2];
  let rateIdx = 0;
  const speedBtn = document.createElement("button");
  speedBtn.type = "button";
  speedBtn.className = "mv-btn mv-speed";
  speedBtn.setAttribute("data-testid", "fs-video-speed");
  speedBtn.textContent = "1×";
  speedBtn.setAttribute("aria-label", t("fullscreen.speed"));

  const muteBtn = document.createElement("button");
  muteBtn.type = "button";
  muteBtn.className = "mv-btn mv-mute";
  muteBtn.setAttribute("data-testid", "fs-video-mute");
  muteBtn.setAttribute("aria-pressed", "false");
  muteBtn.setAttribute("aria-label", t("fullscreen.mute"));
  muteBtn.appendChild(mediaIconSvg("vol-on", 14));

  const fsActive = Boolean(opts?.isFullscreen?.());
  const fsBtn = document.createElement("button");
  fsBtn.type = "button";
  fsBtn.className = "mv-btn mv-fs";
  fsBtn.setAttribute("data-testid", "fs-video-fullscreen");
  fsBtn.setAttribute("aria-pressed", String(fsActive));
  fsBtn.setAttribute("aria-label", fsActive ? t("fullscreen.exitNative") : t("fullscreen.enterNative"));
  fsBtn.appendChild(mediaIconSvg(fsActive ? "fs-exit" : "fs-enter", 15));

  const syncPlay = () => {
    const playing = !video.paused && !video.ended;
    playBtn.dataset.playing = String(playing);
    playBtn.setAttribute("aria-pressed", String(playing));
    playBtn.setAttribute("aria-label", playing ? t("fullscreen.pauseVideo") : t("fullscreen.playVideo"));
    playBtn.replaceChildren(mediaIconSvg(playing ? "pause" : "play", 15));
  };
  const syncTime = () => {
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const cur = video.currentTime || 0;
    timeEl.textContent = `${formatMediaTime(cur)} / ${formatMediaTime(dur)}`;
    seek.value = dur > 0 ? String(Math.round((cur / dur) * 1000)) : "0";
  };
  const syncMute = () => {
    muteBtn.setAttribute("aria-pressed", String(video.muted));
    muteBtn.replaceChildren(mediaIconSvg(video.muted ? "vol-off" : "vol-on", 14));
  };

  const togglePlay = () => {
    if (video.paused || video.ended) void video.play().catch(() => {});
    else video.pause();
  };
  playBtn.addEventListener("click", togglePlay);
  video.addEventListener("play", syncPlay);
  video.addEventListener("pause", syncPlay);
  video.addEventListener("ended", syncPlay);
  video.addEventListener("timeupdate", syncTime);
  video.addEventListener("durationchange", syncTime);

  seek.addEventListener("input", () => {
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    if (dur > 0) video.currentTime = (Number(seek.value) / 1000) * dur;
    syncTime();
  });
  speedBtn.addEventListener("click", () => {
    rateIdx = (rateIdx + 1) % rates.length;
    const r = rates[rateIdx]!;
    video.playbackRate = r;
    speedBtn.textContent = `${r}×`;
  });
  muteBtn.addEventListener("click", () => {
    video.muted = !video.muted;
    syncMute();
  });
  fsBtn.addEventListener("click", () => {
    opts?.onToggleFullscreen?.();
  });

  controls.append(playBtn, timeEl, seek, speedBtn, muteBtn, fsBtn);
  shell.append(video, controls);
  return shell;
}

const WAVE_BARS = [
  28, 46, 62, 38, 78, 92, 64, 48, 84, 70, 52, 88, 96, 74,
  58, 42, 80, 90, 66, 54, 76, 86, 60, 44, 72, 56, 40, 32,
];

function buildInteractiveAudio(asset: MediaAsset): HTMLElement {
  const shell = document.createElement("div");
  shell.className = "fs-audio-shell";
  shell.setAttribute("data-testid", "fs-audio-player");

  const audio = document.createElement("audio");
  audio.className = "fs-audio-el";
  audio.src = asset.url!;
  audio.preload = "metadata";
  audio.setAttribute("aria-label", asset.name);

  const panel = document.createElement("div");
  panel.className = "au-panel";

  const top = document.createElement("div");
  top.className = "au-top";
  const eyebrow = document.createElement("span");
  eyebrow.className = "au-eyebrow";
  eyebrow.textContent = `AUDIO INSTRUMENT · ${(asset.mime?.split("/")[1] ?? "AUDIO").toUpperCase()}`;
  const dot = document.createElement("span");
  dot.className = "au-led";
  dot.setAttribute("aria-hidden", "true");
  top.append(eyebrow, dot);

  const name = document.createElement("h3");
  name.className = "au-name";
  name.textContent = asset.name;

  // Deterministic monochrome waveform bar display
  const wave = document.createElement("div");
  wave.className = "au-wave";
  wave.setAttribute("aria-hidden", "true");
  isolateControlEvents(wave);
  const bars: HTMLElement[] = [];
  for (const pct of WAVE_BARS) {
    const b = document.createElement("i");
    b.style.height = `${pct}%`;
    wave.appendChild(b);
    bars.push(b);
  }

  const seek = document.createElement("input");
  seek.type = "range";
  seek.className = "mv-seek au-seek";
  seek.min = "0";
  seek.max = "1000";
  seek.value = "0";
  seek.setAttribute("data-testid", "fs-audio-seek");
  seek.setAttribute("aria-label", t("fullscreen.audioPosition"));
  isolateControlEvents(seek);

  const timeEl = document.createElement("div");
  timeEl.className = "au-time";
  timeEl.setAttribute("data-testid", "fs-audio-time");
  timeEl.textContent = "00:00 / 00:00";

  const transport = document.createElement("div");
  transport.className = "au-transport";
  isolateControlEvents(transport);

  const back10 = document.createElement("button");
  back10.type = "button";
  back10.className = "au-skip";
  back10.setAttribute("data-testid", "fs-audio-back10");
  back10.setAttribute("aria-label", t("fullscreen.back10"));
  back10.append(mediaIconSvg("back10", 14), document.createTextNode("-10s"));

  const playBtn = document.createElement("button");
  playBtn.type = "button";
  playBtn.className = "au-play";
  playBtn.setAttribute("data-testid", "fs-audio-play");
  playBtn.dataset.playing = "false";
  playBtn.setAttribute("aria-pressed", "false");
  playBtn.setAttribute("aria-label", t("fullscreen.playAudio"));
  playBtn.appendChild(mediaIconSvg("play", 20));

  const fwd10 = document.createElement("button");
  fwd10.type = "button";
  fwd10.className = "au-skip";
  fwd10.setAttribute("data-testid", "fs-audio-fwd10");
  fwd10.setAttribute("aria-label", t("fullscreen.forward10"));
  fwd10.append(document.createTextNode("+10s"), mediaIconSvg("fwd10", 14));

  transport.append(back10, playBtn, fwd10);

  const aux = document.createElement("div");
  aux.className = "au-aux";
  isolateControlEvents(aux);

  const rates = [1, 1.25, 1.5, 2];
  let rateIdx = 0;
  const speedBtn = document.createElement("button");
  speedBtn.type = "button";
  speedBtn.className = "au-pill";
  speedBtn.setAttribute("data-testid", "fs-audio-speed");
  speedBtn.textContent = "1×";
  speedBtn.setAttribute("aria-label", t("fullscreen.speed"));

  const muteBtn = document.createElement("button");
  muteBtn.type = "button";
  muteBtn.className = "au-pill";
  muteBtn.setAttribute("data-testid", "fs-audio-mute");
  muteBtn.setAttribute("aria-pressed", "false");
  muteBtn.setAttribute("aria-label", t("fullscreen.mute"));
  muteBtn.append(mediaIconSvg("vol-on", 13), document.createTextNode(t("fullscreen.volume")));

  aux.append(speedBtn, muteBtn);

  const syncPlay = () => {
    const playing = !audio.paused && !audio.ended;
    playBtn.dataset.playing = String(playing);
    playBtn.setAttribute("aria-pressed", String(playing));
    playBtn.setAttribute("aria-label", playing ? t("fullscreen.pauseAudio") : t("fullscreen.playAudio"));
    playBtn.replaceChildren(mediaIconSvg(playing ? "pause" : "play", 20));
    panel.classList.toggle("is-playing", playing);
  };
  const syncTime = () => {
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    const cur = audio.currentTime || 0;
    const ratio = dur > 0 ? Math.min(1, cur / dur) : 0;
    timeEl.textContent = `${formatMediaTime(cur)} / ${formatMediaTime(dur)}`;
    seek.value = String(Math.round(ratio * 1000));
    const lit = Math.round(ratio * bars.length);
    bars.forEach((b, i) => b.classList.toggle("is-past", i < lit));
  };
  const syncMute = () => {
    muteBtn.setAttribute("aria-pressed", String(audio.muted));
    muteBtn.replaceChildren(mediaIconSvg(audio.muted ? "vol-off" : "vol-on", 13), document.createTextNode(audio.muted ? t("fullscreen.muted") : t("fullscreen.volume")));
  };

  playBtn.addEventListener("click", () => {
    if (audio.paused || audio.ended) void audio.play().catch(() => {});
    else audio.pause();
  });
  back10.addEventListener("click", () => {
    audio.currentTime = Math.max(0, (audio.currentTime || 0) - 10);
    syncTime();
  });
  fwd10.addEventListener("click", () => {
    const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
    audio.currentTime = dur > 0 ? Math.min(dur, (audio.currentTime || 0) + 10) : (audio.currentTime || 0) + 10;
    syncTime();
  });
  seek.addEventListener("input", () => {
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    if (dur > 0) audio.currentTime = (Number(seek.value) / 1000) * dur;
    syncTime();
  });
  wave.addEventListener("click", (e) => {
    const r = wave.getBoundingClientRect();
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    if (dur > 0 && r.width > 0) {
      const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      audio.currentTime = ratio * dur;
      syncTime();
    }
  });
  speedBtn.addEventListener("click", () => {
    rateIdx = (rateIdx + 1) % rates.length;
    const r = rates[rateIdx]!;
    audio.playbackRate = r;
    speedBtn.textContent = `${r}×`;
  });
  muteBtn.addEventListener("click", () => {
    audio.muted = !audio.muted;
    syncMute();
  });

  audio.addEventListener("play", syncPlay);
  audio.addEventListener("pause", syncPlay);
  audio.addEventListener("ended", syncPlay);
  audio.addEventListener("loadedmetadata", syncTime);
  audio.addEventListener("timeupdate", syncTime);
  audio.addEventListener("durationchange", syncTime);

  panel.append(top, name, wave, seek, timeEl, transport, aux);
  shell.append(audio, panel);
  return shell;
}

/** Renders a media asset using strictly DOM nodes (zero innerHTML). */
export function renderMedia(
  asset: MediaAsset,
  onAspect?: (aspect: number) => void,
  opts: { interactive?: boolean; onToggleFullscreen?: () => void; isFullscreen?: () => boolean } = {},
): Element {
  if (asset.kind === "video" && asset.url) {
    if (opts.interactive) return buildInteractiveVideo(asset, onAspect, opts);
    const v = document.createElement("video");
    v.src = asset.url;
    v.muted = true;
    v.playsInline = true;
    v.preload = "metadata";
    v.setAttribute("aria-label", asset.name);
    v.addEventListener("loadedmetadata", () => {
      if (v.videoWidth && v.videoHeight) onAspect?.(v.videoWidth / v.videoHeight);
    });
    return v;
  }
  if (asset.kind === "audio" && asset.url) {
    if (opts.interactive) return buildInteractiveAudio(asset);
    const box = document.createElement("div");
    box.className = "file-box audio-thumb";
    box.append(mediaIconSvg("audio", 20), document.createTextNode(asset.name));
    return box;
  }
  if (asset.kind === "pdf" && asset.url && !opts.interactive) {
    const wrap = document.createElement("div");
    wrap.className = "pdf-thumb";
    const img = document.createElement("img");
    img.src = `${asset.url}/pdf/page/1?thumb=1`;
    img.alt = asset.name;
    img.decoding = "async";
    img.draggable = false;
    img.addEventListener("load", () => {
      if (img.naturalWidth && img.naturalHeight) onAspect?.(img.naturalWidth / img.naturalHeight);
    });
    img.addEventListener("error", () => {
      wrap.classList.add("is-fallback");
      const fb = document.createElement("div");
      fb.className = "file-box pdf-thumb-fallback";
      const badge = document.createElement("span");
      badge.className = "pdf-thumb-badge";
      badge.textContent = t("fullscreen.kind.pdf");
      fb.append(mediaIconSvg("file", 20), badge, document.createTextNode(asset.name));
      wrap.replaceChildren(fb);
    });
    wrap.appendChild(img);
    return wrap;
  }
  if ((asset.kind === "image" || asset.kind === "svg") && asset.url) {
    const img = document.createElement("img");
    img.src = asset.url;
    img.alt = asset.name;
    img.decoding = "async";
    img.draggable = false;
    img.addEventListener("load", () => {
      if (img.naturalWidth && img.naturalHeight) onAspect?.(img.naturalWidth / img.naturalHeight);
    });
    return img;
  }
  const box = document.createElement("div");
  box.className = "file-box";
  box.append(mediaIconSvg("file", 18), document.createTextNode(asset.name));
  return box;
}

const ARROW: Record<Direction, string> = { right: "→", left: "←", up: "↑", down: "↓" };

function textSheet(card: Card): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "fs-text";
  const q = document.createElement("h3");
  q.className = "ft-q";
  q.textContent = card.question;
  const body = document.createElement("p");
  body.className = "ft-body";
  body.textContent = card.body || card.gist;
  wrap.append(q, body);
  if (card.doneMeans) {
    const d = document.createElement("p");
    d.className = "ft-done";
    d.textContent = t("fullscreen.done", { text: card.doneMeans });
    wrap.appendChild(d);
  }
  const ul = document.createElement("ul");
  (["right", "left", "up", "down"] as Direction[]).forEach((dir) => {
    const c: ChoiceOption | null = card.choices[dir];
    const li = document.createElement("li");
    if (!c) li.className = "null";
    const ar = document.createElement("span");
    ar.className = "ar";
    ar.textContent = ARROW[dir];
    const txt = document.createElement("span");
    txt.textContent = c ? c.label + (c.recommended ? ` (${t("card.recommended")})` : "") : t("fullscreen.noChoiceWall");
    if (c?.detail) {
      const s = document.createElement("small");
      s.textContent = c.detail;
      txt.appendChild(s);
    }
    li.append(ar, txt);
    ul.appendChild(li);
  });
  wrap.appendChild(ul);
  return wrap;
}

export interface FullscreenEls {
  root: HTMLElement;
  stage: HTMLElement;
  zoom: HTMLElement;
  frame: HTMLElement;
  hudTop: HTMLElement;
  hudBot: HTMLElement;
  navRow: HTMLElement;
  counter: HTMLElement;
  kindBadge: HTMLElement;
  title: HTMLElement;
  closeBtn: HTMLButtonElement;
  prevBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
  strip: HTMLElement;
  hint: HTMLElement;
  rotateBtn: HTMLButtonElement;
  compareBtn?: HTMLButtonElement | null;
  zoomResetBtn: HTMLButtonElement;
  zoomVal: HTMLElement;
  nativeFsBtn?: HTMLButtonElement | null;
  hudToggleBtn?: HTMLButtonElement | null;
  shareBtn?: HTMLButtonElement | null;
  downloadBtn?: HTMLButtonElement | null;
  pdfBar?: HTMLElement | null;
  pdfPrevBtn?: HTMLButtonElement | null;
  pdfNextBtn?: HTMLButtonElement | null;
  pdfPageLabel?: HTMLElement | null;
  pdfOpenLink?: HTMLAnchorElement | null;
}

interface PdfMetaPayload {
  ok?: boolean;
  pages?: number;
  totalPages?: number;
  truncated?: boolean;
  renderer?: string;
  aspect?: number;
}

export interface FullscreenOpenOptions {
  compare?: boolean;
  compareA?: number;
  compareB?: number;
  comparePct?: number;
}

export class FullscreenController {
  private card: Card | null = null;
  private index = 0;
  private aspect = 1;
  private compareMode = false;
  private compareA = 0;
  private compareB = 1;
  private comparePct = 50;
  private pdfPage = 1;
  private pdfTotalPages = 0;
  private pdfFallback = false;
  private pdfLoadSeq = 0;
  private pdfPreloaded = new Set<string>();
  /** User override from 縦横切替. null = automatic. */
  private manualRotate: boolean | null = null;
  private hudHidden = false;
  private nativeFullscreen = false;
  private immersiveFallback = false;
  private lastNativeExitAt = 0;
  private listenersAttached = false;
  private rotateTimer = 0;
  private layoutRaf = 0;
  private ghostClickTimer = 0;
  private ghostClickArmed = false;
  private currentActionTarget: ResolvedDownloadTarget | null = null;
  private currentActionAsset: MediaAsset | null = null;
  private mediaActionSeq = 0;
  private readonly mediaActionAborts = new Set<AbortController>();
  private saveBusy = false;
  private shareBusy = false;
  rotated = false;
  onSlideChange?: () => void;
  onClose?: () => void;
  onAfterClose?: () => void;

  private readonly handleResize = (): void => {
    if (!this.isOpen) return;
    this.updateLayoutMetrics();
    this.applyRotation();
  };

  private readonly handleFullscreenChange = (): void => {
    if (!this.isOpen) return;
    const active = Boolean(getNativeFullscreenElement());
    if (this.nativeFullscreen && !active) {
      this.lastNativeExitAt = performance.now();
    }
    this.nativeFullscreen = active;
    if (active) {
      this.immersiveFallback = false;
    }
    this.syncFullscreenUi();
    this.updateLayoutMetrics();
    this.applyRotation();
  };

  private readonly handleHudFocusIn = (): void => {
    if (this.isOpen && this.hudHidden) {
      this.setHudHidden(false);
    }
  };

  /**
   * 1-shot capture-phase guard that swallows the trailing compatibility `click`
   * synthesized by mobile browsers right after a `pointerup` tap restores hidden HUD
   * controls under the same coordinates. Keyboard clicks (`detail === 0` with zeroed
   * coordinates) pass through untouched, and any new `pointerdown` / `touchstart`
   * immediately disarms the guard so a fast intentional 2nd tap always succeeds.
   */
  private readonly handleGhostClickCapture = (e: Event): void => {
    if (!this.ghostClickArmed) return;
    const pe = e as PointerEvent;
    const isKeyboardClick =
      pe.detail === 0 &&
      (pe.pointerType === "" || pe.pointerType === undefined) &&
      (pe.clientX ?? 0) === 0 &&
      (pe.clientY ?? 0) === 0;
    if (isKeyboardClick) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation?.();
    this.disarmGhostClickGuard();
  };

  private readonly handleNextPointerDownCapture = (): void => {
    this.disarmGhostClickGuard();
  };

  private armGhostClickGuard(): void {
    this.disarmGhostClickGuard();
    this.ghostClickArmed = true;
    this.els.root.addEventListener("click", this.handleGhostClickCapture, true);
    this.els.root.addEventListener("pointerdown", this.handleNextPointerDownCapture, true);
    this.els.root.addEventListener("touchstart", this.handleNextPointerDownCapture, { capture: true, passive: true });
    this.ghostClickTimer = window.setTimeout(() => {
      this.ghostClickTimer = 0;
      this.disarmGhostClickGuard();
    }, 400);
  }

  private disarmGhostClickGuard(): void {
    if (this.ghostClickTimer) {
      clearTimeout(this.ghostClickTimer);
      this.ghostClickTimer = 0;
    }
    if (!this.ghostClickArmed) return;
    this.ghostClickArmed = false;
    this.els.root.removeEventListener("click", this.handleGhostClickCapture, true);
    this.els.root.removeEventListener("pointerdown", this.handleNextPointerDownCapture, true);
    this.els.root.removeEventListener("touchstart", this.handleNextPointerDownCapture, true);
  }

  constructor(private els: FullscreenEls) {
    this.els.closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.close();
    });
    this.els.prevBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.prev();
    });
    this.els.nextBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.next();
    });
    this.els.nativeFsBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      void this.toggleNativeFullscreen();
    });
    this.els.hudToggleBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleHud();
    });
    if (this.els.shareBtn) {
      isolateControlEvents(this.els.shareBtn);
      this.els.shareBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void this.handleShareClick();
      });
    }
    if (this.els.downloadBtn) {
      isolateControlEvents(this.els.downloadBtn);
      this.els.downloadBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void this.handleDownloadClick();
      });
    }
    this.els.pdfPrevBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.prevPdfPage();
    });
    this.els.pdfNextBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.nextPdfPage();
    });
    this.els.pdfOpenLink?.addEventListener("click", (e) => {
      e.stopPropagation();
    });
  }

  private attachSessionListeners(): void {
    if (this.listenersAttached) return;
    this.listenersAttached = true;
    window.addEventListener?.("resize", this.handleResize);
    document.addEventListener?.("fullscreenchange", this.handleFullscreenChange);
    document.addEventListener?.("webkitfullscreenchange", this.handleFullscreenChange);
    this.els.hudTop.addEventListener("focusin", this.handleHudFocusIn);
    this.els.hudBot.addEventListener("focusin", this.handleHudFocusIn);
  }

  private detachSessionListeners(): void {
    this.disarmGhostClickGuard();
    if (!this.listenersAttached) return;
    this.listenersAttached = false;
    window.removeEventListener?.("resize", this.handleResize);
    document.removeEventListener?.("fullscreenchange", this.handleFullscreenChange);
    document.removeEventListener?.("webkitfullscreenchange", this.handleFullscreenChange);
    this.els.hudTop.removeEventListener("focusin", this.handleHudFocusIn);
    this.els.hudBot.removeEventListener("focusin", this.handleHudFocusIn);
    if (this.rotateTimer) {
      clearTimeout(this.rotateTimer);
      this.rotateTimer = 0;
    }
    if (this.layoutRaf) {
      cancelAnimationFrame(this.layoutRaf);
      this.layoutRaf = 0;
    }
  }

  get isOpen(): boolean {
    return !this.els.root.hidden;
  }

  get currentCard(): Card | null {
    return this.card;
  }

  get currentIndex(): number {
    return this.index;
  }

  get totalMedia(): number {
    return this.card?.media.length ?? 0;
  }

  get currentMedia(): MediaAsset | null {
    return this.card?.media[this.index] ?? null;
  }

  get isPdfMode(): boolean {
    if (this.compareMode) return false;
    const m = this.currentMedia;
    return !!m && m.kind === "pdf" && !!m.url;
  }

  get currentPdfPage(): number {
    return this.pdfPage;
  }

  get currentPdfTotalPages(): number {
    return this.pdfTotalPages;
  }

  get hasPrev(): boolean {
    if (this.isPdfMode && !this.pdfFallback && this.pdfPage > 1) return true;
    return this.totalMedia > 1 && this.index > 0;
  }

  get hasNext(): boolean {
    if (this.isPdfMode && !this.pdfFallback && this.pdfTotalPages > 1 && this.pdfPage < this.pdfTotalPages) return true;
    return this.totalMedia > 1 && this.index < this.totalMedia - 1;
  }

  get isZoomableMedia(): boolean {
    if (this.compareMode) return false;
    const m = this.currentMedia;
    if (!m) return false;
    if (m.kind === "pdf") return !this.pdfFallback && !!m.url;
    return m.kind === "image" || m.kind === "svg" || m.kind === "animated-svg";
  }

  get isCompareMode(): boolean {
    return this.compareMode;
  }

  get canCompare(): boolean {
    return comparableImages(this.card?.media ?? []).length >= 2;
  }

  get isHudHidden(): boolean {
    return this.hudHidden;
  }

  get isNativeFullscreen(): boolean {
    return this.nativeFullscreen || Boolean(getNativeFullscreenElement());
  }

  get isFullscreenMode(): boolean {
    return this.isNativeFullscreen || this.immersiveFallback;
  }

  get isImmersiveFallback(): boolean {
    return this.immersiveFallback;
  }

  get canToggleHudByTap(): boolean {
    if (this.compareMode) return this.hudHidden || this.immersiveFallback;
    const kind = this.els.frame.dataset.kind;
    if (kind === "image" || kind === "svg" || kind === "animated-svg" || kind === "video") return true;
    if (kind === "pdf") return !this.pdfFallback;
    return false;
  }

  private canShowHudToggleButton(): boolean {
    return this.canToggleHudByTap || this.compareMode;
  }

  private canRotateCurrent(): boolean {
    const kind = this.els.frame.dataset.kind;
    return (
      kind === "image" ||
      kind === "svg" ||
      kind === "animated-svg" ||
      kind === "video" ||
      (kind === "pdf" && !this.pdfFallback)
    );
  }

  setHudHidden(hidden: boolean): void {
    const next = Boolean(hidden) && this.isOpen;
    this.hudHidden = next;
    this.els.root.classList.toggle("is-hud-hidden", next);
    this.els.root.dataset.hud = next ? "hidden" : "visible";
    if (!next && this.immersiveFallback) {
      this.immersiveFallback = false;
      this.syncFullscreenUi();
    }
    if (this.els.hudToggleBtn) {
      this.els.hudToggleBtn.setAttribute("aria-pressed", String(next));
      this.els.hudToggleBtn.setAttribute("aria-label", next ? t("fullscreen.showHud") : t("fullscreen.hideHud"));
      this.els.hudToggleBtn.replaceChildren(mediaIconSvg(next ? "hud-show" : "hud-hide", 16));
    }
    if (this.isOpen) {
      this.updateLayoutMetrics();
      if (this.rotated) {
        this.updateRotBounds();
        this.scheduleLayoutRefresh();
      }
    }
  }

  toggleHud(): boolean {
    if (!this.isOpen) return false;
    this.setHudHidden(!this.hudHidden);
    return this.hudHidden;
  }

  /** Toggle HUD from a pointer/touch tap; arms 1-shot ghost-click guard when restoring hidden HUD. */
  toggleHudFromPointerTap(): boolean {
    if (!this.isOpen) return false;
    const wasHidden = this.hudHidden || this.immersiveFallback;
    this.setHudHidden(!this.hudHidden);
    if (wasHidden && !this.hudHidden) {
      this.armGhostClickGuard();
    }
    return this.hudHidden;
  }

  /** Restore hidden HUD from a pointer/touch tap (e.g. compare image surface) with ghost-click suppression. */
  restoreHudFromPointerTap(): void {
    if (!this.isOpen) return;
    if (!this.hudHidden && !this.immersiveFallback) return;
    this.setHudHidden(false);
    this.armGhostClickGuard();
  }

  private syncFullscreenUi(): void {
    const nativeOn = this.isNativeFullscreen;
    const active = nativeOn || this.immersiveFallback;
    const mode = nativeOn ? "native" : this.immersiveFallback ? "fallback" : "off";
    this.els.root.classList.toggle("is-native-fs", mode === "native");
    this.els.root.classList.toggle("is-fs-fallback", mode === "fallback");
    this.els.root.dataset.fullscreen = mode;
    const label = active ? t("fullscreen.exitNative") : t("fullscreen.enterNative");
    const icon = active ? "fs-exit" : "fs-enter";
    if (this.els.nativeFsBtn) {
      this.els.nativeFsBtn.setAttribute("aria-pressed", String(active));
      this.els.nativeFsBtn.setAttribute("aria-label", label);
      this.els.nativeFsBtn.replaceChildren(mediaIconSvg(icon, 16));
    }
    const videoFsBtn = this.els.frame.querySelector<HTMLButtonElement>('[data-testid="fs-video-fullscreen"]');
    if (videoFsBtn) {
      videoFsBtn.setAttribute("aria-pressed", String(active));
      videoFsBtn.setAttribute("aria-label", label);
      videoFsBtn.replaceChildren(mediaIconSvg(icon, 15));
    }
  }

  private activateImmersiveFallback(): void {
    this.nativeFullscreen = false;
    this.immersiveFallback = true;
    this.setHudHidden(true);
    this.syncFullscreenUi();
  }

  private async enterNativeFullscreen(): Promise<boolean> {
    const root = this.els.root as FullscreenHTMLElement;
    if (!isNativeFullscreenSupported(root)) {
      this.activateImmersiveFallback();
      return true;
    }
    try {
      const req =
        typeof root.requestFullscreen === "function"
          ? root.requestFullscreen()
          : root.webkitRequestFullscreen?.();
      if (req && typeof (req as Promise<void>).then === "function") {
        await req;
      }
    } catch {
      if (!this.isOpen) return false;
      this.activateImmersiveFallback();
      return true;
    }
    if (!this.isOpen) {
      await this.exitNativeFullscreen();
      return false;
    }
    const activeEl = getNativeFullscreenElement();
    if (activeEl || (typeof root.webkitRequestFullscreen === "function" && typeof root.requestFullscreen !== "function")) {
      this.nativeFullscreen = true;
      this.immersiveFallback = false;
      this.syncFullscreenUi();
      this.updateLayoutMetrics();
      this.applyRotation();
      return true;
    }
    this.activateImmersiveFallback();
    return true;
  }

  async exitNativeFullscreen(): Promise<void> {
    const doc = document as FullscreenDocument;
    // Clear nativeFullscreen BEFORE calling exitFullscreen so the resulting fullscreenchange
    // is recognized as programmatic (never re-arming the 180ms browser-initiated Esc guard).
    this.nativeFullscreen = false;
    this.immersiveFallback = false;
    if (getNativeFullscreenElement()) {
      try {
        const res =
          typeof doc.exitFullscreen === "function"
            ? doc.exitFullscreen()
            : doc.webkitExitFullscreen?.();
        if (res && typeof (res as Promise<void>).then === "function") {
          await res.catch(() => {});
        }
      } catch {
        /* ignore */
      }
    }
    this.syncFullscreenUi();
    if (this.isOpen) {
      this.updateLayoutMetrics();
      this.applyRotation();
    }
  }

  async toggleNativeFullscreen(): Promise<boolean> {
    if (!this.isOpen) return false;
    if (this.isNativeFullscreen) {
      await this.exitNativeFullscreen();
      return false;
    }
    if (this.immersiveFallback) {
      this.immersiveFallback = false;
      this.setHudHidden(false);
      this.syncFullscreenUi();
      return false;
    }
    return this.enterNativeFullscreen();
  }

  /** Staged Escape: exit native fullscreen or immersive fallback first; close viewer on subsequent Esc. */
  handleEscape(): "exited-fullscreen" | "closed" {
    if (!this.isOpen) return "closed";
    if (this.isNativeFullscreen) {
      void this.exitNativeFullscreen();
      return "exited-fullscreen";
    }
    if (this.immersiveFallback) {
      this.immersiveFallback = false;
      this.setHudHidden(false);
      this.syncFullscreenUi();
      return "exited-fullscreen";
    }
    if (this.lastNativeExitAt > 0 && performance.now() - this.lastNativeExitAt < 180) {
      this.lastNativeExitAt = 0;
      return "exited-fullscreen";
    }
    this.close();
    return "closed";
  }

  toggleActiveVideoPlayback(): boolean {
    const video = this.els.frame.querySelector<HTMLVideoElement>("video.fs-video");
    if (!video) return false;
    if (video.paused || video.ended) void video.play().catch(() => {});
    else video.pause();
    return true;
  }

  /** Safe viewer-only gesture edges: left = next media, right = prev media, down = close, up = wall. Never decides a card. */
  gestureEdges(): Record<Direction, boolean> {
    if (this.compareMode) {
      return {
        left: false,
        right: false,
        down: true,
        up: false,
      };
    }
    return {
      left: this.hasNext,
      right: this.hasPrev,
      down: true,
      up: false,
    };
  }

  stopActiveMedia(): void {
    this.els.frame.querySelectorAll<HTMLMediaElement>("video, audio").forEach((m) => {
      try {
        m.pause();
      } catch {
        /* ignore */
      }
    });
  }

  open(card: Card, startIndex = 0, opts: FullscreenOpenOptions = {}): void {
    this.stopActiveMedia();
    resetCompareDrag();
    this.card = card;
    const total = card.media.length;
    this.index = total > 0 ? Math.max(0, Math.min(total - 1, startIndex)) : 0;
    const cmpCount = comparableImages(card.media).length;
    this.compareMode = Boolean(opts.compare) && cmpCount >= 2;
    const [a, b] = resolveComparePair(cmpCount, opts.compareA, opts.compareB);
    this.compareA = a;
    this.compareB = b;
    this.comparePct = clampComparePct(opts.comparePct ?? 50);
    this.manualRotate = null;
    this.nativeFullscreen = Boolean(getNativeFullscreenElement());
    this.immersiveFallback = false;
    this.lastNativeExitAt = 0;
    this.els.root.hidden = false;
    document.body.classList.add("fs-open");
    this.attachSessionListeners();
    this.setHudHidden(false);
    this.syncFullscreenUi();
    this.buildFilmstrip();
    this.renderSlide();
  }

  toggleCompare(): void {
    if (!this.canCompare) return;
    resetCompareDrag();
    this.compareMode = !this.compareMode;
    if (this.compareMode && this.card) {
      // Start with the image the owner actually opened, even in a mixed strip.
      const images = comparableImages(this.card.media);
      const active = images.findIndex(entry => entry.mediaIndex === this.index);
      if (active >= 0 && active !== this.compareA && active !== this.compareB) {
        this.compareA = active;
        this.compareB = (active + 1) % images.length;
        this.comparePct = 50;
      }
    }
    this.manualRotate = null;
    this.renderSlide();
    this.onSlideChange?.();
  }

  go(nextIndex: number): boolean {
    if (!this.card || !this.card.media.length) return false;
    const clamped = Math.max(0, Math.min(this.card.media.length - 1, nextIndex));
    if (clamped === this.index) return false;
    this.stopActiveMedia();
    this.index = clamped;
    this.manualRotate = null;
    this.renderSlide();
    this.onSlideChange?.();
    return true;
  }

  prev(): boolean {
    if (this.isPdfMode && !this.pdfFallback && this.pdfPage > 1) {
      return this.goPdfPage(this.pdfPage - 1);
    }
    return this.go(this.index - 1);
  }

  next(): boolean {
    if (this.isPdfMode && !this.pdfFallback && this.pdfTotalPages > 1 && this.pdfPage < this.pdfTotalPages) {
      return this.goPdfPage(this.pdfPage + 1);
    }
    return this.go(this.index + 1);
  }

  prevPdfPage(): boolean {
    if (!this.isPdfMode || this.pdfFallback || this.pdfPage <= 1) return false;
    return this.goPdfPage(this.pdfPage - 1);
  }

  nextPdfPage(): boolean {
    if (!this.isPdfMode || this.pdfFallback || this.pdfTotalPages <= 1 || this.pdfPage >= this.pdfTotalPages) return false;
    return this.goPdfPage(this.pdfPage + 1);
  }

  goPdfPage(targetPage: number): boolean {
    const media = this.currentMedia;
    if (!this.isPdfMode || this.pdfFallback || !media || !media.url) return false;
    const total = Math.max(1, this.pdfTotalPages);
    const clamped = Math.max(1, Math.min(total, targetPage));
    if (clamped === this.pdfPage) return false;
    this.pdfPage = clamped;
    const seq = ++this.pdfLoadSeq;
    this.mountPdfPageImage(media, clamped, seq, false);
    this.syncPdfBar(media);
    this.syncNavButtons();
    this.setZoom(1, 0, 0);
    this.setStage(0, 0, 0, false);
    this.onSlideChange?.();
    this.preloadPdfPage(media, clamped + 1);
    return true;
  }

  private hidePdfBar(): void {
    if (this.els.pdfBar) this.els.pdfBar.hidden = true;
    this.pdfFallback = false;
    this.pdfPage = 1;
    this.pdfTotalPages = 0;
  }

  private syncPdfBar(media: MediaAsset, loading = false): void {
    const bar = this.els.pdfBar;
    if (!bar) return;
    bar.hidden = false;
    if (this.els.pdfOpenLink && media.url) {
      this.els.pdfOpenLink.href = media.url;
      this.els.pdfOpenLink.textContent = t("fullscreen.pdfOpen");
    }
    if (this.els.pdfPageLabel) {
      if (loading) {
        this.els.pdfPageLabel.textContent = t("fullscreen.pdfLoading");
      } else if (this.pdfFallback || this.pdfTotalPages <= 0) {
        this.els.pdfPageLabel.textContent = t("fullscreen.kind.pdf");
      } else {
        this.els.pdfPageLabel.textContent = t("fullscreen.pdfPageOf", { page: this.pdfPage, total: this.pdfTotalPages });
      }
    }
    const disableNav = loading || this.pdfFallback || this.pdfTotalPages <= 1;
    if (this.els.pdfPrevBtn) this.els.pdfPrevBtn.disabled = disableNav || this.pdfPage <= 1;
    if (this.els.pdfNextBtn) this.els.pdfNextBtn.disabled = disableNav || this.pdfPage >= this.pdfTotalPages;
    this.els.root.dataset.pdfPage = String(this.pdfPage);
    this.els.root.dataset.pdfPages = String(this.pdfTotalPages);
  }

  private syncNavButtons(): void {
    this.els.prevBtn.disabled = !this.hasPrev;
    this.els.nextBtn.disabled = !this.hasNext;
  }

  private preloadPdfPage(media: MediaAsset, page: number): void {
    if (!media.url || page < 1 || page > this.pdfTotalPages) return;
    const url = `${media.url}/pdf/page/${page}`;
    if (this.pdfPreloaded.has(url)) return;
    if (this.pdfPreloaded.size > 64) this.pdfPreloaded.clear();
    this.pdfPreloaded.add(url);
    const img = new Image();
    img.decoding = "async";
    img.src = url;
  }

  private showPdfFallback(media: MediaAsset, reason: string): void {
    this.pdfFallback = true;
    this.pdfTotalPages = 0;
    const box = document.createElement("div");
    box.className = "fs-pdf-fallback";
    box.setAttribute("data-testid", "fs-pdf-fallback");
    const iconWrap = document.createElement("div");
    iconWrap.className = "fs-pdf-fallback-ico";
    iconWrap.appendChild(mediaIconSvg("file", 32));
    const title = document.createElement("h3");
    title.className = "fs-pdf-fallback-name";
    title.textContent = media.name;
    const msg = document.createElement("p");
    msg.className = "fs-pdf-fallback-msg";
    const key =
      reason === "none"
        ? "fullscreen.pdfFallback.none"
        : reason === "too_large"
          ? "fullscreen.pdfFallback.too_large"
          : reason === "encrypted"
            ? "fullscreen.pdfFallback.encrypted"
            : "fullscreen.pdfFallback.error";
    msg.textContent = t(key);
    box.append(iconWrap, title, msg);
    if (media.url) {
      const link = document.createElement("a");
      link.className = "fs-pill accent fs-pdf-fallback-link";
      link.href = media.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = t("fullscreen.pdfOpen");
      link.addEventListener("click", (e) => e.stopPropagation());
      box.appendChild(link);
    }
    this.els.frame.replaceChildren(box);
    this.syncPdfBar(media, false);
    this.syncNavButtons();
    this.syncHudButtonVisibility();
    this.setZoom(1, 0, 0);
    this.applyRotation();
  }

  private mountPdfPageImage(media: MediaAsset, page: number, seq: number, isInitialLoad: boolean): { isLoaded: () => boolean } {
    let loaded = false;
    const wrap = document.createElement("div");
    wrap.className = "fs-pdf-page-wrap";
    const img = document.createElement("img");
    img.className = "fs-pdf-page-img";
    img.src = `${media.url}/pdf/page/${page}`;
    img.alt = `${media.name} (${page})`;
    img.decoding = "async";
    img.draggable = false;
    img.addEventListener("load", () => {
      if (seq !== this.pdfLoadSeq || !this.isOpen || this.currentMedia !== media) return;
      loaded = true;
      if (img.naturalWidth && img.naturalHeight) {
        this.aspect = img.naturalWidth / img.naturalHeight;
        this.applyRotation();
      }
    });
    img.addEventListener("error", () => {
      if (seq !== this.pdfLoadSeq || !this.isOpen || this.currentMedia !== media) return;
      if (isInitialLoad && this.pdfFallback) return;
      this.showPdfFallback(media, "error");
    });
    wrap.appendChild(img);
    this.els.frame.replaceChildren(wrap);
    return { isLoaded: () => loaded };
  }

  private openPdfSlide(media: MediaAsset): void {
    const seq = ++this.pdfLoadSeq;
    this.pdfPage = 1;
    this.pdfTotalPages = 1;
    this.pdfFallback = false;
    this.syncPdfBar(media, true);
    const page1 = this.mountPdfPageImage(media, 1, seq, true);
    void fetch(`${media.url}/pdf`, { headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as PdfMetaPayload;
      })
      .then((meta) => {
        if (seq !== this.pdfLoadSeq || !this.isOpen || this.currentMedia !== media) return;
        const renderer = String(meta.renderer ?? "");
        const pages = Number(meta.pages ?? 0);
        if (renderer === "none" || renderer === "too_large" || renderer === "encrypted" || renderer === "invalid" || !Number.isInteger(pages) || pages <= 0) {
          this.showPdfFallback(media, renderer || "error");
          return;
        }
        this.pdfTotalPages = pages;
        if (typeof meta.aspect === "number" && Number.isFinite(meta.aspect) && meta.aspect > 0 && !page1.isLoaded()) {
          this.aspect = meta.aspect;
          this.applyRotation();
        }
        this.syncPdfBar(media, false);
        this.syncNavButtons();
        this.updateRotBounds();
        this.preloadPdfPage(media, 2);
      })
      .catch(() => {
        if (seq !== this.pdfLoadSeq || !this.isOpen || this.currentMedia !== media) return;
        if (!page1.isLoaded()) {
          this.showPdfFallback(media, "error");
        } else {
          this.syncPdfBar(media, false);
          this.syncNavButtons();
        }
      });
  }

  private renderSlide(): void {
    const card = this.card;
    if (!card) return;
    this.cancelPendingMediaActions();
    const media = card.media[this.index];
    const total = card.media.length;
    const cmpImgs = comparableImages(card.media);
    const canCmp = cmpImgs.length >= 2;
    if (this.els.compareBtn) {
      this.els.compareBtn.hidden = !canCmp;
      this.els.compareBtn.setAttribute("aria-pressed", String(this.compareMode && canCmp));
      this.els.compareBtn.textContent = this.compareMode && canCmp ? t("fullscreen.single") : t("fullscreen.compare");
    }
    this.els.frame.replaceChildren();
    ++this.pdfLoadSeq;
    if (this.compareMode && canCmp) {
      this.hidePdfBar();
      const [aIdx, bIdx] = resolveComparePair(cmpImgs.length, this.compareA, this.compareB);
      this.compareA = aIdx;
      this.compareB = bIdx;
      const before = cmpImgs[aIdx]!.asset;
      const after = cmpImgs[bIdx]!.asset;
      const activeCompareAsset = this.index === cmpImgs[bIdx]!.mediaIndex ? after : before;
      if (this.index !== cmpImgs[aIdx]!.mediaIndex && this.index !== cmpImgs[bIdx]!.mediaIndex) {
        this.index = cmpImgs[aIdx]!.mediaIndex;
      }
      const shell = document.createElement("div");
      shell.className = "fs-compare-shell";
      shell.setAttribute("data-testid", "fs-compare-shell");
      const slider = createCompareSlider({
        before,
        after,
        initialPct: this.comparePct,
        variant: "fullscreen",
        renderAsset: (m) => renderMedia(m),
        onPctChange: (p) => {
          this.comparePct = p;
        },
        isHudHidden: () => this.hudHidden || this.immersiveFallback,
        onTapSurface: () => {
          this.restoreHudFromPointerTap();
        },
      });
      shell.appendChild(slider.root);
      if (cmpImgs.length >= 3) {
        shell.appendChild(
          createComparePairBar({
            images: cmpImgs,
            beforeIdx: aIdx,
            afterIdx: bIdx,
            variant: "fullscreen",
            onChange: (nextA, nextB) => {
              const prevA = this.compareA;
              const prevB = this.compareB;
              this.compareA = nextA;
              this.compareB = nextB;
              if (nextA !== prevA && cmpImgs[nextA]) {
                this.index = cmpImgs[nextA]!.mediaIndex;
              } else if (nextB !== prevB && cmpImgs[nextB]) {
                this.index = cmpImgs[nextB]!.mediaIndex;
              }
              this.renderSlide();
            },
          }),
        );
      }
      this.els.frame.appendChild(shell);
      this.els.frame.setAttribute("aria-label", `${card.title} (${before.name} / ${after.name})`);
      this.els.frame.dataset.kind = "compare";
      this.els.root.dataset.mediaKind = "compare";
      this.els.counter.textContent = `${aIdx + 1} / ${bIdx + 1}`;
      this.els.counter.hidden = false;
      this.els.kindBadge.textContent = t("fullscreen.compare");
      this.els.kindBadge.hidden = false;
      this.els.title.textContent = `${before.name} ↔ ${after.name}`;
      this.els.rotateBtn.hidden = true;
      this.els.hint.textContent = t("fullscreen.hintCompare");
      this.els.root.dataset.index = String(this.index);
      this.els.root.dataset.total = String(total);
      this.els.navRow.hidden = true;
      this.els.root.classList.remove("has-multi");
      this.syncDownloadButton(activeCompareAsset);
      this.syncHudButtonVisibility();
      this.setZoom(1, 0, 0);
      this.setStage(0, 0, 0, false);
      this.updateLayoutMetrics();
      this.applyRotation();
      return;
    }
    if (media) {
      if (media.kind === "pdf" && media.url) {
        this.aspect = media.aspect;
        this.els.frame.setAttribute("aria-label", `${card.title}（${media.name}）`);
        this.els.frame.dataset.kind = "pdf";
        this.els.root.dataset.mediaKind = "pdf";
        this.els.counter.textContent = `${this.index + 1} / ${total}`;
        this.els.counter.hidden = false;
        this.els.kindBadge.textContent = mediaKindLabel(media.kind);
        this.els.kindBadge.hidden = false;
        this.els.title.textContent = media.name;
        this.els.rotateBtn.hidden = false;
        this.els.hint.textContent = t("fullscreen.pdfHint");
        this.openPdfSlide(media);
      } else {
        this.hidePdfBar();
        const canRotate =
          media.kind === "image" ||
          media.kind === "svg" ||
          media.kind === "animated-svg" ||
          media.kind === "video";
        this.aspect = media.aspect;
        this.els.frame.appendChild(
          renderMedia(
            media,
            (a) => {
              this.aspect = a;
              this.applyRotation();
            },
            {
              interactive: true,
              onToggleFullscreen: () => void this.toggleNativeFullscreen(),
              isFullscreen: () => this.isFullscreenMode,
            },
          ),
        );
        this.els.frame.setAttribute("aria-label", `${card.title}（${media.name}）`);
        this.els.frame.dataset.kind = media.kind;
        this.els.root.dataset.mediaKind = media.kind;
        this.els.counter.textContent = `${this.index + 1} / ${total}`;
        this.els.counter.hidden = false;
        this.els.kindBadge.textContent = mediaKindLabel(media.kind);
        this.els.kindBadge.hidden = false;
        this.els.title.textContent = media.name;
        this.els.rotateBtn.hidden = !canRotate;
        this.els.hint.textContent = total > 1 ? t("fullscreen.hintMulti") : canRotate ? t("fullscreen.hintRotate") : t("fullscreen.hintClose");
      }
    } else {
      this.hidePdfBar();
      this.aspect = window.innerWidth / Math.max(1, window.innerHeight);
      this.els.frame.appendChild(textSheet(card));
      this.els.frame.setAttribute("aria-label", t("fullscreen.frameText", { title: card.title }));
      this.els.frame.dataset.kind = "text";
      this.els.root.dataset.mediaKind = "text";
      this.els.counter.hidden = true;
      this.els.kindBadge.hidden = true;
      this.els.title.textContent = `#${card.itemNumber} ${card.title}`;
      this.els.rotateBtn.hidden = true;
      this.els.hint.textContent = t("fullscreen.hintText");
    }
    this.els.root.dataset.index = String(this.index);
    this.els.root.dataset.total = String(total);

    const multi = total > 1;
    this.els.navRow.hidden = !multi;
    this.els.prevBtn.disabled = !this.hasPrev;
    this.els.nextBtn.disabled = !this.hasNext;
    this.els.root.classList.toggle("has-multi", multi);

    this.syncDownloadButton(media ?? null);
    this.syncHudButtonVisibility();
    this.syncFullscreenUi();
    this.syncFilmstripActive();
    this.setZoom(1, 0, 0);
    this.setStage(0, 0, 0, false);
    this.updateLayoutMetrics();
    this.applyRotation();
    this.scheduleLayoutRefresh();
  }

  private activeDownloadAsset(): MediaAsset | null {
    if (!this.card) return null;
    if (this.compareMode) {
      const cmpImgs = comparableImages(this.card.media);
      if (cmpImgs.length >= 2) {
        const [aIdx, bIdx] = resolveComparePair(cmpImgs.length, this.compareA, this.compareB);
        return this.index === cmpImgs[bIdx]!.mediaIndex ? cmpImgs[bIdx]!.asset : cmpImgs[aIdx]!.asset;
      }
    }
    return this.currentMedia;
  }

  private setMediaActionBusy(kind: "save" | "share", busy: boolean): void {
    if (kind === "save") this.saveBusy = busy;
    else this.shareBusy = busy;
    const btn = kind === "save" ? this.els.downloadBtn : this.els.shareBtn;
    if (!btn) return;
    btn.disabled = busy;
    if (busy) btn.setAttribute("aria-busy", "true");
    else btn.removeAttribute("aria-busy");
  }

  private cancelPendingMediaActions(): void {
    this.mediaActionSeq += 1;
    for (const ac of this.mediaActionAborts) ac.abort();
    this.mediaActionAborts.clear();
    this.setMediaActionBusy("save", false);
    this.setMediaActionBusy("share", false);
  }

  /**
   * Marks the button busy for one save / share. In the Android app the button comes back by itself
   * when nothing is heard for a while; the action stays alive and its result is still shown.
   */
  private beginMediaAction(kind: "save" | "share"): { signal: AbortSignal; live: () => boolean; end: () => void } {
    const seq = ++this.mediaActionSeq;
    const ac = new AbortController();
    this.mediaActionAborts.add(ac);
    this.setMediaActionBusy(kind, true);
    this.updateLayoutMetrics();
    const release = () => {
      if (seq === this.mediaActionSeq) this.setMediaActionBusy(kind, false);
    };
    const stopWaiting = isAndroidApp() ? afterVisible(ANDROID_BUSY_RELEASE_MS, release) : null;
    return {
      signal: ac.signal,
      live: () => this.isOpen && !ac.signal.aborted,
      end: () => {
        stopWaiting?.();
        this.mediaActionAborts.delete(ac);
        release();
      },
    };
  }

  private showMediaFailure(kind: "save" | "share", reason: MediaFailReason): void {
    showCopyToast(t(kind === "save" ? "fullscreen.saveFailed" : "fullscreen.shareFailed", { reason: t(`fullscreen.failed.${reason}`) }), 3500);
  }

  private async handleDownloadClick(): Promise<void> {
    if (!this.isOpen || this.saveBusy || this.shareBusy) return;
    const target = this.currentActionTarget;
    const asset = this.currentActionAsset;
    if (!target) return;

    const action = this.beginMediaAction("save");
    try {
      const result = await saveMediaAsset(target, {
        mime: resolveAssetMime(asset, target.filename),
        signal: action.signal,
      });
      if (!action.live()) return;
      if (result.status === "saved") {
        showCopyToast(t("fullscreen.saved", { name: result.filename }));
      } else if (result.status === "saved-fallback") {
        showCopyToast(t("fullscreen.savedToDownloads", { name: result.filename }));
      } else if (result.status === "update-app") {
        showCopyToast(t("fullscreen.updateApp"), 3500);
      } else if (result.status === "error") {
        this.showMediaFailure("save", result.reason);
      }
      // status === "cancelled": silent (no toast, no error)
    } catch {
      if (action.live()) this.showMediaFailure("save", "other");
    } finally {
      action.end();
    }
  }

  private async handleShareClick(): Promise<void> {
    if (!this.isOpen || this.saveBusy || this.shareBusy) return;
    const target = this.currentActionTarget;
    const asset = this.currentActionAsset;
    if (!target || !asset) return;

    const action = this.beginMediaAction("share");
    try {
      const result = await shareMediaAsset(asset, target, { signal: action.signal });
      if (!action.live()) return;
      if (result.status === "shared") {
        showCopyToast(t("fullscreen.shared"));
      } else if (result.status === "share-sheet-opened") {
        showCopyToast(t("fullscreen.shareSheetOpened"));
      } else if (result.status === "copied-image") {
        showCopyToast(t("fullscreen.imageCopied"));
      } else if (result.status === "update-app") {
        showCopyToast(t("fullscreen.updateApp"), 3500);
      } else if (result.status === "error") {
        this.showMediaFailure("share", result.reason);
      }
      // status === "cancelled": silent (no toast, no error)
    } catch {
      if (action.live()) this.showMediaFailure("share", "other");
    } finally {
      action.end();
    }
  }

  private syncDownloadButton(asset: MediaAsset | null): void {
    const dlBtn = this.els.downloadBtn;
    const shareBtn = this.els.shareBtn;
    const dlLabel = t("fullscreen.download");
    const shareLabel = t("fullscreen.share");
    if (dlBtn) {
      dlBtn.setAttribute("aria-label", dlLabel);
      dlBtn.setAttribute("title", dlLabel);
    }
    if (shareBtn) {
      shareBtn.setAttribute("aria-label", shareLabel);
      shareBtn.setAttribute("title", shareLabel);
    }
    const origin = typeof window !== "undefined" ? window.location?.origin : undefined;
    const target = asset ? resolveDownloadTarget(asset.url, asset.name, asset.mime, origin) : null;
    this.currentActionAsset = target ? asset : null;
    this.currentActionTarget = target;

    if (!target) {
      if (dlBtn) {
        dlBtn.hidden = true;
        dlBtn.removeAttribute("data-download-url");
        dlBtn.removeAttribute("data-download-name");
      }
      if (shareBtn) {
        shareBtn.hidden = true;
        shareBtn.removeAttribute("data-share-mode");
      }
      return;
    }

    if (dlBtn) {
      dlBtn.hidden = false;
      dlBtn.setAttribute("data-download-url", target.href);
      dlBtn.setAttribute("data-download-name", target.filename);
    }
    if (shareBtn) {
      const mode = resolveShareMode(asset, target);
      if (mode === "none") {
        shareBtn.hidden = true;
        shareBtn.removeAttribute("data-share-mode");
      } else {
        shareBtn.hidden = false;
        shareBtn.setAttribute("data-share-mode", mode);
      }
    }
  }

  refreshLocale(): void {
    this.syncDownloadButton(this.isOpen ? this.activeDownloadAsset() : null);
  }

  private syncHudButtonVisibility(): void {
    const canToggle = this.canShowHudToggleButton();
    if (this.els.hudToggleBtn) {
      this.els.hudToggleBtn.hidden = !canToggle;
    }
    if (!canToggle && this.hudHidden && !this.immersiveFallback) {
      this.setHudHidden(false);
    }
  }

  private buildFilmstrip(): void {
    const strip = this.els.strip;
    strip.replaceChildren();
    const list = this.card?.media ?? [];
    if (list.length <= 1) {
      strip.hidden = true;
      return;
    }
    list.forEach((m, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `fs-thumb kind-${m.kind}`;
      btn.setAttribute("role", "tab");
      btn.setAttribute("data-testid", `fs-thumb-${i}`);
      btn.setAttribute("aria-label", `${i + 1} / ${list.length}: ${mediaKindLabel(m.kind)} ${m.name}`);
      btn.dataset.idx = String(i);
      if ((m.kind === "image" || m.kind === "svg") && m.url) {
        const img = document.createElement("img");
        img.src = m.url;
        img.alt = "";
        img.decoding = "async";
        img.draggable = false;
        // A copy that cannot load (e.g. deleted from outside) shows the kind icon, never a broken image.
        img.addEventListener("error", () => {
          img.replaceWith(mediaIconSvg("image", 15));
        });
        btn.appendChild(img);
      } else if (m.kind === "pdf" && m.url) {
        const img = document.createElement("img");
        img.src = `${m.url}/pdf/page/1?thumb=1`;
        img.alt = "";
        img.decoding = "async";
        img.draggable = false;
        img.addEventListener("error", () => {
          img.replaceWith(mediaIconSvg("file", 15));
        });
        btn.appendChild(img);
      } else {
        const iconKind = m.kind === "video" ? "video" : m.kind === "audio" ? "audio" : "file";
        btn.appendChild(mediaIconSvg(iconKind, 15));
      }
      const badge = document.createElement("span");
      badge.className = "fs-thumb-n";
      badge.textContent = String(i + 1);
      btn.appendChild(badge);
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.go(i);
      });
      strip.appendChild(btn);
    });
    strip.hidden = false;
  }

  private syncFilmstripActive(): void {
    const items = this.els.strip.querySelectorAll<HTMLButtonElement>(".fs-thumb");
    items.forEach((btn, i) => {
      const on = i === this.index;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", String(on));
      if (on) btn.scrollIntoView?.({ inline: "center", block: "nearest", behavior: "smooth" });
    });
  }

  close(): void {
    ++this.pdfLoadSeq;
    this.cancelPendingMediaActions();
    this.detachSessionListeners();
    if (getNativeFullscreenElement()) {
      const doc = document as FullscreenDocument;
      try {
        const res =
          typeof doc.exitFullscreen === "function"
            ? doc.exitFullscreen()
            : doc.webkitExitFullscreen?.();
        if (res && typeof (res as Promise<void>).catch === "function") {
          void res.catch(() => {});
        }
      } catch {
        /* ignore */
      }
    }
    this.nativeFullscreen = false;
    this.immersiveFallback = false;
    this.lastNativeExitAt = 0;
    this.hudHidden = false;
    this.hidePdfBar();
    this.stopActiveMedia();
    resetCompareDrag();
    this.compareMode = false;
    this.els.root.hidden = true;
    this.els.root.classList.remove("is-hud-hidden", "is-native-fs", "is-fs-fallback");
    this.els.root.dataset.hud = "visible";
    this.els.root.dataset.fullscreen = "off";
    this.els.root.style.removeProperty?.("--fs-hud-top-h");
    this.els.root.style.removeProperty?.("--fs-hud-bot-h");
    document.body?.style?.removeProperty?.("--fs-hud-top-h");
    document.body?.style?.removeProperty?.("--fs-hud-bot-h");
    this.els.frame.classList.remove("turning", "rot");
    this.els.frame.replaceChildren();
    this.els.strip.replaceChildren();
    this.clearRotBounds();
    this.syncDownloadButton(null);
    this.syncFullscreenUi();
    this.card = null;
    this.index = 0;
    document.body.classList.remove("fs-open");
    this.onClose?.();
    this.onAfterClose?.();
  }

  toggleRotate(): void {
    if (!this.canRotateCurrent()) return;
    this.manualRotate = !this.rotated;
    const f = this.els.frame;
    f.classList.add("turning");
    if (this.rotateTimer) clearTimeout(this.rotateTimer);
    this.rotateTimer = window.setTimeout(() => {
      this.rotateTimer = 0;
      f.classList.remove("turning");
    }, 280);
    this.applyRotation();
  }

  private clearRotBounds(): void {
    this.els.frame.style.removeProperty?.("--fs-rot-w");
    this.els.frame.style.removeProperty?.("--fs-rot-h");
    this.els.frame.style.removeProperty?.("--fs-rot-cy");
  }

  private updateLayoutMetrics(): void {
    if (!this.isOpen || typeof document === "undefined") return;
    const topH = Math.ceil(this.els.hudTop.getBoundingClientRect().height || 0);
    const botH = Math.ceil(this.els.hudBot.getBoundingClientRect().height || 0);
    if (topH > 0) {
      this.els.root.style.setProperty("--fs-hud-top-h", `${topH}px`);
      document.body?.style?.setProperty?.("--fs-hud-top-h", `${topH}px`);
    }
    if (botH > 0) {
      this.els.root.style.setProperty("--fs-hud-bot-h", `${botH}px`);
      document.body?.style?.setProperty?.("--fs-hud-bot-h", `${botH}px`);
    }
  }

  private scheduleLayoutRefresh(): void {
    if (this.layoutRaf) cancelAnimationFrame(this.layoutRaf);
    this.layoutRaf = requestAnimationFrame(() => {
      this.layoutRaf = 0;
      if (!this.isOpen) return;
      this.updateLayoutMetrics();
      if (this.rotated) this.updateRotBounds();
    });
  }

  private updateRotBounds(): void {
    if (!this.isOpen || !this.rotated) {
      this.clearRotBounds();
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const topH = this.els.hudTop.getBoundingClientRect().height || 56;
    const botH = this.els.hudBot.getBoundingClientRect().height || 88;
    const safeTop = this.hudHidden ? 8 : Math.ceil(topH) + 8;
    const safeBot = this.hudHidden ? 8 : Math.ceil(botH) + 8;
    const safeH = Math.max(120, vh - safeTop - safeBot);
    const safeW = Math.max(120, vw - 16);
    this.els.frame.style.setProperty("--fs-rot-w", `${safeH}px`);
    this.els.frame.style.setProperty("--fs-rot-h", `${safeW}px`);
    this.els.frame.style.setProperty("--fs-rot-cy", `${safeTop + safeH / 2}px`);
  }

  private applyRotation(): void {
    const canRotate = this.canRotateCurrent();
    const auto = canRotate && shouldRotate(this.aspect, window.innerWidth, window.innerHeight);
    this.rotated = canRotate ? (this.manualRotate ?? auto) : false;
    this.els.frame.classList.toggle("rot", this.rotated);
    this.els.root.dataset.rotated = String(this.rotated);
    this.els.rotateBtn.hidden = !canRotate;
    this.els.rotateBtn.setAttribute("aria-pressed", String(this.rotated));
    this.els.rotateBtn.setAttribute("aria-label", this.rotated ? t("fullscreen.orientationRotated") : t("fullscreen.orientationUpright"));
    if (this.rotated) {
      this.updateRotBounds();
      this.scheduleLayoutRefresh();
    } else {
      this.clearRotBounds();
    }
  }

  setZoom(scale: number, panX: number, panY: number): void {
    this.els.zoom.style.transform = scale === 1 && panX === 0 && panY === 0 ? "" : `translate(${panX}px, ${panY}px) scale(${scale})`;
    this.els.root.dataset.scale = scale.toFixed(2);
    const zoomed = scale > 1.05;
    this.els.zoomResetBtn.hidden = !zoomed;
    this.els.zoomVal.textContent = `${scale.toFixed(1)}×`;
  }

  setStage(x: number, y: number, rotDeg: number, animate: boolean): void {
    this.els.stage.style.transition = animate ? "transform .22s cubic-bezier(.2,.8,.2,1)" : "none";
    this.els.stage.style.transform = x === 0 && y === 0 && rotDeg === 0 ? "" : `translate(${x}px, ${y}px) rotate(${rotDeg}deg)`;
  }
}
