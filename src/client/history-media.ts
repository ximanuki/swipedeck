// Item #445: small thumbnails of the answered question's media on answer history rows (the global
// history sheet and a bot's history in the agent dialog). Tapping one opens the same fullscreen
// viewer as the card. DOM only (createElement / textContent), never innerHTML. Urls come from the
// server (`/api/history-media/<32 hex>` or the demo deck's static samples) and are re-checked here.
// When retention removed the media, a quiet "expired" note replaces it (never a broken image).

import type { HistoryRecord, MediaAsset } from "../shared/types";
import { mediaIconSvg, mediaKindLabel, renderMedia } from "./fullscreen";
import { t } from "./i18n";

const SAFE_HISTORY_MEDIA_URL_RE = /^(?:\/api\/history-media\/[0-9a-f]{32}|\/api\/sandbox-media\/[a-z0-9-]+)$/;

/** Media of a history row that the client may show (same-origin, expected url shapes only). */
export function safeHistoryMedia(record: Pick<HistoryRecord, "media">): MediaAsset[] {
  return (record.media ?? []).filter((m) => !!m && typeof m.url === "string" && SAFE_HISTORY_MEDIA_URL_RE.test(m.url));
}

function iconFor(kind: MediaAsset["kind"]): SVGElement {
  if (kind === "video") return mediaIconSvg("video", 18);
  if (kind === "audio") return mediaIconSvg("audio", 18);
  if (kind === "image" || kind === "svg" || kind === "animated-svg") return mediaIconSvg("image", 18);
  return mediaIconSvg("file", 18);
}

function kindBadge(m: MediaAsset): HTMLElement {
  const badge = document.createElement("span");
  badge.className = "hm-badge";
  badge.textContent = mediaKindLabel(m.kind);
  return badge;
}

/** A quiet icon tile (with its kind label) used for audio / files, and when a preview fails to load. */
function iconFace(m: MediaAsset): HTMLElement {
  const face = document.createElement("span");
  face.className = "hm-face hm-icon";
  face.setAttribute("aria-hidden", "true");
  face.append(iconFor(m.kind), kindBadge(m));
  return face;
}

/** Thumbnail width follows the picture: square up to 16:9 (the tile's height stays fixed). */
export function thumbAspect(aspect: unknown): number {
  const a = typeof aspect === "number" && Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  return Math.round(Math.min(16 / 9, Math.max(1, a)) * 1000) / 1000;
}

/** The preview inside one tile: the card's own renderer for images, SVG, video and PDF. */
function preview(m: MediaAsset, tile: HTMLElement): HTMLElement {
  if (m.kind === "audio" || m.kind === "file") return iconFace(m);
  const face = document.createElement("span");
  face.className = `hm-face hm-${m.kind}`;
  face.setAttribute("aria-hidden", "true");
  // The real size replaces the server's guess once the picture has loaded.
  const node = renderMedia(m, (aspect) => {
    if (m.kind !== "pdf") tile.style.setProperty("--hm-ar", String(thumbAspect(aspect)));
  });
  face.appendChild(node);
  // Never leave a broken image: swap to the icon tile on any load error.
  const fail = () => face.replaceWith(iconFace(m));
  face.querySelectorAll("img").forEach((img) => {
    img.loading = "lazy";
    img.addEventListener("error", fail, { once: true });
  });
  face.querySelectorAll("video").forEach((v) => v.addEventListener("error", fail, { once: true }));
  if (m.kind === "pdf") face.appendChild(kindBadge(m));
  if (m.kind === "video") {
    const mark = document.createElement("span");
    mark.className = "hm-play";
    mark.appendChild(mediaIconSvg("play", 12));
    face.appendChild(mark);
  }
  return face;
}

/**
 * The thumbnail strip for one history row, the expired note, or null when the question had no media.
 * `onOpen(assets, index)` opens the fullscreen viewer.
 */
export function renderHistoryMedia(
  record: Pick<HistoryRecord, "id" | "media" | "mediaExpired">,
  onOpen: (assets: MediaAsset[], startIndex: number) => void,
): HTMLElement | null {
  const media = safeHistoryMedia(record);
  if (!media.length) {
    if (!record.mediaExpired) return null;
    const note = document.createElement("p");
    note.className = "hm-expired";
    note.setAttribute("data-testid", `history-media-expired-${record.id}`);
    note.append(iconFor("image"), document.createTextNode(t("history.media.expired")));
    note.querySelector("svg")?.setAttribute("aria-hidden", "true");
    return note;
  }
  const strip = document.createElement("div");
  strip.className = "hm-strip";
  strip.setAttribute("role", "group");
  strip.setAttribute("aria-label", t("history.media.aria", { n: media.length }));
  strip.setAttribute("data-testid", `history-media-${record.id}`);
  media.forEach((m, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `hm-thumb kind-${m.kind}`;
    btn.dataset.mediaIdx = String(idx);
    btn.setAttribute("data-testid", `history-media-open-${record.id}-${idx}`);
    btn.setAttribute("aria-label", t("media.openIndex", { n: idx + 1, total: media.length, name: m.name }));
    btn.title = `${mediaKindLabel(m.kind)} · ${m.name}`;
    if (m.kind !== "pdf" && m.kind !== "audio" && m.kind !== "file") btn.style.setProperty("--hm-ar", String(thumbAspect(m.aspect)));
    btn.appendChild(preview(m, btn));
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onOpen(media, idx);
    });
    strip.appendChild(btn);
  });
  return strip;
}
