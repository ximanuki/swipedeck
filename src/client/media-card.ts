// Unified in-card media preview for 1 and 2+ attachments. DOM only (textContent / createElement),
// never innerHTML. Every control is a [data-tap] with data-act (open-media | inline-audio) and
// data-media-idx, routed by main.ts through the card gesture tracker (or click inside the strip).

import type { Card, MediaAsset } from "../shared/types";
import { formatMediaTime, mediaIconSvg, mediaKindLabel, renderMedia } from "./fullscreen";
import { t } from "./i18n";
import { icon } from "./icons";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function tapControl(btn: HTMLButtonElement, act: "open-media" | "inline-audio", idx: number): HTMLButtonElement {
  btn.type = "button";
  btn.dataset.tap = "";
  btn.dataset.act = act;
  btn.dataset.mediaIdx = String(idx);
  return btn;
}

/**
 * Inline audio player shared by the single-attachment card and every audio tile of the strip:
 * hidden <audio data-inline-audio>, play/pause toggle, name + elapsed / duration, 拡大 (fullscreen).
 */
export function inlineAudioControls(m: MediaAsset, idx: number): { audio: HTMLAudioElement; row: HTMLElement } {
  const audio = document.createElement("audio");
  audio.className = "cm-audio-el";
  if (m.url) audio.src = m.url;
  audio.preload = "metadata";
  audio.dataset.inlineAudio = String(idx);

  const playBtn = tapControl(el("button", "cm-audio-play"), "inline-audio", idx);
  playBtn.dataset.playing = "false";
  playBtn.setAttribute("data-testid", `card-audio-toggle-${idx}`);
  playBtn.setAttribute("aria-label", t("media.play", { name: m.name }));
  playBtn.setAttribute("aria-pressed", "false");
  playBtn.appendChild(mediaIconSvg("play", 14));

  const info = el("div", "cm-audio-info");
  const time = el("span", "cm-audio-time", "00:00");
  time.setAttribute("data-testid", `card-audio-time-${idx}`);
  info.append(el("span", "cm-audio-name", m.name), time);

  const openBtn = tapControl(el("button", "cm-tile-open-audio icon-only icon-face"), "open-media", idx);
  openBtn.setAttribute("data-testid", `card-media-open-${idx}`);
  openBtn.setAttribute("aria-label", t("media.openAudio", { name: m.name }));
  openBtn.title = t("media.expand");
  openBtn.append(icon("ownExpand"));

  const row = el("div", "cm-audio-row");
  row.append(playBtn, info, openBtn);

  audio.addEventListener("loadedmetadata", () => {
    if (Number.isFinite(audio.duration)) time.textContent = formatMediaTime(audio.duration);
  });
  audio.addEventListener("timeupdate", () => {
    const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
    time.textContent = `${formatMediaTime(audio.currentTime)} / ${formatMediaTime(dur)}`;
  });
  const sync = () => {
    const playing = !audio.paused && !audio.ended;
    playBtn.dataset.playing = String(playing);
    playBtn.setAttribute("aria-pressed", String(playing));
    playBtn.replaceChildren(mediaIconSvg(playing ? "pause" : "play", 14));
  };
  audio.addEventListener("play", sync);
  audio.addEventListener("pause", sync);
  audio.addEventListener("ended", sync);
  return { audio, row };
}

/** Compact horizontally scrollable strip for 2..N media items. Comparison lives in the viewer. */
export function renderMediaStrip(media: MediaAsset[]): HTMLElement {
  const wrap = el("div", "card-media-strip-wrap");
  wrap.setAttribute("data-testid", "card-media-strip-wrap");

  const strip = el("div", "card-media-strip");
  strip.setAttribute("data-testid", "card-media-strip");
  strip.setAttribute("role", "list");
  strip.setAttribute("aria-label", t("media.stripAria", { n: media.length }));

  media.forEach((m, idx) => {
    const item = el("div", `cm-tile kind-${m.kind}`);
    item.setAttribute("role", "listitem");
    item.dataset.mediaIdx = String(idx);
    item.dataset.mediaKind = m.kind;
    item.dataset.mediaHost = "";
    item.setAttribute("data-testid", idx === 0 ? "card-media" : `card-media-tile-${idx}`);

    const badge = el("span", "cm-badge", `${idx + 1}/${media.length} ${mediaKindLabel(m.kind)}`);

    if (m.kind === "audio" && m.url) {
      const { audio, row } = inlineAudioControls(m, idx);
      item.append(badge, audio, row);
    } else {
      const openBtn = tapControl(el("button", "cm-tile-btn"), "open-media", idx);
      openBtn.setAttribute("data-testid", `card-media-open-${idx}`);
      openBtn.setAttribute("aria-label", t("media.openIndex", { n: idx + 1, total: media.length, name: m.name }));
      openBtn.appendChild(renderMedia(m));
      if (m.kind === "video") {
        const playMark = el("span", "cm-video-mark");
        playMark.setAttribute("aria-hidden", "true");
        playMark.appendChild(mediaIconSvg("play", 14));
        openBtn.appendChild(playMark);
      }
      openBtn.appendChild(badge);
      item.appendChild(openBtn);
    }
    strip.appendChild(item);
  });

  wrap.append(strip);
  return wrap;
}

/**
 * One attachment. Audio: the same inline player as the strip tiles. Anything else: the whole preview
 * is a [data-tap] open-media target, so a tap opens fullscreen in normal and data-overflow modes alike.
 */
export function renderSingleMedia(m: MediaAsset): HTMLElement {
  if (m.kind === "audio" && m.url) {
    const box = el("div", "card-media cm-single-audio");
    box.dataset.mediaIdx = "0";
    box.dataset.mediaKind = m.kind;
    box.dataset.mediaHost = "";
    box.setAttribute("data-testid", "card-media");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", m.name);
    const { audio, row } = inlineAudioControls(m, 0);
    box.append(el("span", "cm-badge", mediaKindLabel(m.kind)), audio, row);
    return box;
  }
  const box = el("div", m.aspect < 1 ? "card-media portrait" : "card-media");
  box.dataset.tap = "";
  box.dataset.act = "open-media";
  box.dataset.mediaIdx = "0";
  box.dataset.mediaKind = m.kind;
  box.setAttribute("data-testid", "card-media");
  box.setAttribute("role", "button");
  box.tabIndex = 0;
  box.setAttribute("aria-label", t("media.openFull", { name: m.name }));
  if (m.kind === "pdf") {
    box.append(el("span", "cm-badge", mediaKindLabel(m.kind)), renderMedia(m), el("span", "tap-hint", t("media.tapHint")));
  } else {
    box.append(renderMedia(m), el("span", "tap-hint", t("media.tapHint")));
  }
  return box;
}

/** The media block for a card: strip for 2+, single preview for 1, null for none. */
export function renderCardMedia(card: Card): HTMLElement | null {
  if (card.media.length >= 2) return renderMediaStrip(card.media);
  const m = card.media[0];
  return m ? renderSingleMedia(m) : null;
}

/** Pauses every inline <audio> (single card and strip tiles) under `root`, except `except`. */
export function stopInlineAudio(root: ParentNode, except?: HTMLMediaElement | null): void {
  root.querySelectorAll<HTMLAudioElement>("audio[data-inline-audio]").forEach((a) => {
    if (a === except) return;
    try {
      a.pause();
    } catch {
      /* ignore */
    }
  });
}

/** Play / pause the inline audio that belongs to `btn` (single media box or strip tile). */
export function toggleInlineAudio(btn: HTMLElement, root: ParentNode): void {
  const host = btn.closest<HTMLElement>("[data-media-host]");
  const audio = host?.querySelector<HTMLAudioElement>("audio[data-inline-audio]");
  if (!audio) return;
  if (audio.paused || audio.ended) {
    stopInlineAudio(root, audio);
    void audio.play().catch(() => {});
  } else {
    audio.pause();
  }
}
