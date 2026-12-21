// Fullscreen viewer wiring: controller construction and the viewer-only gesture map (swipe =
// previous / next / dismiss, single-tap toggles HUD, double-tap / pinch zoom). It never decides the card.

import { isCompareDragging } from "./compare-slider";
import { $ } from "./dom";
import { FullscreenController } from "./fullscreen";
import type { Fx } from "./fx";
import { GestureTracker } from "./gestures";
import { attachDragScroll, bindPointer } from "./pointer";

export function createFullscreen(): FullscreenController {
  attachDragScroll($("fsStrip"));
  return new FullscreenController({
    root: $("fs"),
    stage: $("fsStage"),
    zoom: $("fsZoom"),
    frame: $("fsFrame"),
    hudTop: $("fsHudTop"),
    hudBot: $("fsHudBot"),
    navRow: $("fsNavRow"),
    counter: $("fsCounter"),
    kindBadge: $("fsKind"),
    title: $("fsTitle"),
    closeBtn: $("fsClose") as HTMLButtonElement,
    prevBtn: $("fsPrev") as HTMLButtonElement,
    nextBtn: $("fsNext") as HTMLButtonElement,
    strip: $("fsStrip"),
    hint: $("fsHint"),
    rotateBtn: $("fsRotate") as HTMLButtonElement,
    compareBtn: document.getElementById("fsCompare") as HTMLButtonElement | null,
    zoomResetBtn: $("fsZoomReset") as HTMLButtonElement,
    zoomVal: $("fsZoomVal"),
    nativeFsBtn: document.getElementById("fsNativeFs") as HTMLButtonElement | null,
    hudToggleBtn: document.getElementById("fsHudToggle") as HTMLButtonElement | null,
    shareBtn: document.getElementById("fsShare") as HTMLButtonElement | null,
    downloadBtn: document.getElementById("fsDownload") as HTMLButtonElement | null,
    pdfBar: document.getElementById("fsPdfBar"),
    pdfPrevBtn: document.getElementById("fsPdfPrev") as HTMLButtonElement | null,
    pdfNextBtn: document.getElementById("fsPdfNext") as HTMLButtonElement | null,
    pdfPageLabel: document.getElementById("fsPdfPage"),
    pdfOpenLink: document.getElementById("fsPdfOpen") as HTMLAnchorElement | null,
  });
}

export function bindFullscreenInput(fs: FullscreenController, fx: Fx, isBusy: () => boolean): GestureTracker {
  const fsTracker = new GestureTracker({
    edges: () => fs.gestureEdges(),
    zoomable: true,
    config: { zoomEpsilon: 1.05 },
    isBlocked: isCompareDragging,
  });
  let fsTapHudTimer = 0;
  function clearFsTapHud(): void {
    window.clearTimeout(fsTapHudTimer);
    fsTapHudTimer = 0;
  }
  fs.onSlideChange = () => {
    clearFsTapHud();
    fsTracker.resetZoom();
  };
  fs.onClose = () => clearFsTapHud();
  const fsScale = () => Number($("fs").dataset.scale ?? "1");
  const TAP_IGNORED_SELECTOR =
    ".fs-audio-shell, .fs-pdf-bar, #fsPdfBar, .fs-pdf-fallback, .cmp-slider, .cmp-pair-bar, [data-compare-surface], .mv-controls, .au-wave, .au-seek, .au-transport, .au-aux, .fs-hud-top, .fs-hud-bot, button, input, select, textarea, a";
  bindPointer(
    $("fsStage"),
    fsTracker,
    (ev, downTarget) => {
      if (!fs.isOpen || isBusy()) return;
      switch (ev.kind) {
        case "press":
          // Cancel pending single-tap HUD toggle immediately when a 2nd tap starts (enables touch double-tap zoom).
          clearFsTapHud();
          break;
        case "drag":
          clearFsTapHud();
          // Safe viewer-only drag feedback: NEVER show decision spotlight or glows.
          fs.setStage(ev.view.x, ev.view.y, 0, false);
          break;
        case "tap":
          fs.setStage(0, 0, 0, true);
          if (fs.canToggleHudByTap && !downTarget?.closest(TAP_IGNORED_SELECTOR)) {
            clearFsTapHud();
            if (fs.isZoomableMedia) {
              if (fsScale() <= 1.05) {
                fsTapHudTimer = window.setTimeout(() => {
                  fsTapHudTimer = 0;
                  if (fs.isOpen && fsScale() <= 1.05) fs.toggleHudFromPointerTap();
                }, 260);
              }
            } else {
              fs.toggleHudFromPointerTap();
            }
          }
          break;
        case "double-tap": {
          clearFsTapHud();
          if (!fs.isZoomableMedia) break;
          if (fsScale() > 1.05) {
            fsTracker.resetZoom();
            fs.setZoom(1, 0, 0);
          } else {
            fsTracker.scale = 2;
            fsTracker.panX = 0;
            fsTracker.panY = 0;
            fs.setZoom(2, 0, 0);
          }
          break;
        }
        case "zoom":
          clearFsTapHud();
          if (fs.isZoomableMedia) fs.setZoom(ev.scale, ev.panX, ev.panY);
          break;
        case "commit":
          clearFsTapHud();
          // Safe viewer-only navigation & dismiss: NEVER decides the underlying card!
          if (ev.dir === "left") {
            if (fs.next()) fx.lockTick();
            fs.setStage(0, 0, 0, true);
          } else if (ev.dir === "right") {
            if (fs.prev()) fx.lockTick();
            fs.setStage(0, 0, 0, true);
          } else if (ev.dir === "down") {
            fs.close();
            fs.setStage(0, 0, 0, false);
          } else {
            fs.setStage(0, 0, 0, true);
          }
          break;
        case "wall-bounce":
        case "snap-back":
          clearFsTapHud();
          fs.setStage(0, 0, 0, true);
          break;
      }
    },
    {
      // Interactive player controls and Before/After comparison sliders inside fullscreen handle their own pointer/touch scrubbing cleanly.
      skip: (target) => !!target.closest(".mv-controls, .au-wave, .au-seek, .au-transport, .au-aux, .cmp-slider, .cmp-pair-bar, [data-compare-surface], .fs-pdf-bar, #fsPdfBar, .fs-pdf-fallback, button, input, select, textarea, a"),
    },
  );

  $("fsRotate").addEventListener("click", (e) => {
    e.stopPropagation();
    fs.toggleRotate();
  });
  document.getElementById("fsCompare")?.addEventListener("click", (e) => {
    e.stopPropagation();
    fs.toggleCompare();
  });
  $("fsZoomReset").addEventListener("click", (e) => {
    e.stopPropagation();
    fsTracker.resetZoom();
    fs.setZoom(1, 0, 0);
  });
  return fsTracker;
}
