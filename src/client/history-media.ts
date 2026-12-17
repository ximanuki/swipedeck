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

/**
 * The preview inside one tile: the card's own renderer for images, SVG, video and PDF.
 * `onBroken` runs when a picture or video cannot load (its file is gone): the row drops that tile.
 */
function preview(m: MediaAsset, tile: HTMLElement, onBroken: () => void): HTMLElement {
  if (m.kind === "audio" || m.kind === "file") return iconFace(m);
  const face = document.createElement("span");
  face.className = `hm-face hm-${m.kind}`;
  face.setAttribute("aria-hidden", "true");
  // The real size replaces the server's guess once the picture has loaded.
  const node = renderMedia(m, (aspect) => {
    if (m.kind !== "pdf") tile.style.setProperty("--hm-ar", String(thumbAspect(aspect)));
  });
  face.appendChild(node);
  // Never leave a broken image. A PDF thumbnail can fail only because the page renderer is missing,
  // so it falls back to the icon tile (the document itself still opens); a picture or video that
  // fails means the copy is gone, so its tile leaves the strip and the fullscreen list.
  let failed = false;
  const fail = () => {
    if (failed) return;
    failed = true;
    if (m.kind === "pdf") face.replaceWith(iconFace(m));
    else onBroken();
  };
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

/** The quiet note shown when retention (or a missing copy) removed every piece of a row's media. */
function expiredNote(recordId: string): HTMLElement {
  const note = document.createElement("p");
  note.className = "hm-expired";
  note.setAttribute("data-testid", `history-media-expired-${recordId}`);
  note.append(iconFor("image"), document.createTextNode(t("history.media.expired")));
  note.querySelector("svg")?.setAttribute("aria-hidden", "true");
  return note;
}

/**
 * The thumbnail strip for one history row, the expired note, or null when the question had no media.
 * `onOpen(assets, index)` opens the fullscreen viewer with the pieces still shown in the strip.
 */
export function renderHistoryMedia(
  record: Pick<HistoryRecord, "id" | "media" | "mediaExpired">,
  onOpen: (assets: MediaAsset[], startIndex: number) => void,
): HTMLElement | null {
  const media = safeHistoryMedia(record);
  if (!media.length) return record.mediaExpired ? expiredNote(record.id) : null;
  const strip = document.createElement("div");
  strip.className = "hm-strip";
  strip.setAttribute("role", "group");
  strip.setAttribute("data-testid", `history-media-${record.id}`);
  // The pieces still shown, in order. A tile whose file is gone leaves both the strip and this list,
  // so the fullscreen viewer never pages onto a broken image either.
  const live: { m: MediaAsset; btn: HTMLButtonElement }[] = [];
  const label = () => {
    strip.setAttribute("aria-label", t("history.media.aria", { n: live.length }));
    live.forEach(({ m, btn }, idx) => {
      btn.dataset.mediaIdx = String(idx);
      btn.setAttribute("aria-label", t("media.openIndex", { n: idx + 1, total: live.length, name: m.name }));
    });
  };
  media.forEach((m, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `hm-thumb kind-${m.kind}`;
    btn.setAttribute("data-testid", `history-media-open-${record.id}-${idx}`);
    btn.title = `${mediaKindLabel(m.kind)} · ${m.name}`;
    if (m.kind !== "pdf" && m.kind !== "audio" && m.kind !== "file") btn.style.setProperty("--hm-ar", String(thumbAspect(m.aspect)));
    const entry = { m, btn };
    live.push(entry);
    btn.appendChild(
      preview(m, btn, () => {
        const at = live.indexOf(entry);
        if (at < 0) return;
        live.splice(at, 1);
        btn.remove();
        if (!live.length) strip.replaceWith(expiredNote(record.id));
        else label();
      }),
    );
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const at = live.indexOf(entry);
      if (at < 0) return;
      onOpen(
        live.map((x) => x.m),
        at,
      );
    });
    strip.appendChild(btn);
  });
  label();
  return strip;
}
