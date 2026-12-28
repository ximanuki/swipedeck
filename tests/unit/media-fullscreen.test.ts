// Item #395 Unit Tests: FullscreenController true Fullscreen API + graceful fallback,
// staged Escape handling, close() cleanup, video 90° rotation, HUD visibility toggle,
// keyboard shortcuts (f / h / Esc / Space), and JA/EN i18n parity.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Card, MediaAsset } from "../../src/shared/types";
import { installMiniDom, MiniElement, MiniEvent, type InstalledDom } from "./helpers/mini-dom";

let dom: InstalledDom;
let fsMod: typeof import("../../src/client/fullscreen");
let keyMod: typeof import("../../src/client/keyboard");
let i18n: typeof import("../../src/client/i18n");

beforeAll(async () => {
  dom = installMiniDom({ language: "ja-JP" });
  const g = globalThis as Record<string, unknown>;
  g.innerWidth = 1440;
  g.innerHeight = 900;
  g.addEventListener = () => {};
  g.removeEventListener = () => {};
  g.setTimeout = setTimeout;
  g.clearTimeout = clearTimeout;
  fsMod = await import("../../src/client/fullscreen");
  keyMod = await import("../../src/client/keyboard");
  i18n = await import("../../src/client/i18n");
});

afterAll(() => dom.restore());

afterEach(() => {
  i18n.resetLocaleForTests();
  const doc = document as unknown as Record<string, unknown>;
  delete doc.fullscreenElement;
  delete doc.webkitFullscreenElement;
  delete doc.fullscreenEnabled;
  delete doc.webkitFullscreenEnabled;
  delete doc.exitFullscreen;
  delete doc.webkitExitFullscreen;
  const g = globalThis as Record<string, unknown>;
  g.innerWidth = 1440;
  g.innerHeight = 900;
});

function makeViewer() {
  const mk = (tag: string, id?: string) => {
    const el = document.createElement(tag) as unknown as MiniElement;
    if (id) el.id = id;
    el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 60, width: 400, height: 60, x: 0, y: 0 });
    return el;
  };
  const root = mk("div", "fs");
  root.hidden = true;
  const stage = mk("div", "fsStage");
  const zoom = mk("div", "fsZoom");
  const frame = mk("div", "fsFrame");
  const hudTop = mk("div", "fsHudTop");
  const hudBot = mk("div", "fsHudBot");
  hudBot.getBoundingClientRect = () => ({ left: 0, top: 800, right: 400, bottom: 900, width: 400, height: 100, x: 0, y: 0 });
  const navRow = mk("div", "fsNavRow");
  const counter = mk("span", "fsCounter");
  const kindBadge = mk("span", "fsKind");
  const title = mk("span", "fsTitle");
  const closeBtn = mk("button", "fsClose");
  const prevBtn = mk("button", "fsPrev");
  const nextBtn = mk("button", "fsNext");
  const strip = mk("div", "fsStrip");
  const hint = mk("span", "fsHint");
  const rotateBtn = mk("button", "fsRotate");
  const compareBtn = mk("button", "fsCompare");
  const zoomResetBtn = mk("button", "fsZoomReset");
  const zoomVal = mk("b", "fsZoomVal");
  const nativeFsBtn = mk("button", "fsNativeFs");
  const hudToggleBtn = mk("button", "fsHudToggle");

  zoom.appendChild(frame);
  stage.appendChild(zoom);
  hudTop.append(counter, kindBadge, title, hudToggleBtn, nativeFsBtn, closeBtn);
  hudBot.append(navRow, strip, hint, compareBtn, rotateBtn, zoomResetBtn);
  root.append(stage, hudTop, hudBot);
  document.body.appendChild(root as unknown as Node);

  const ctrl = new fsMod.FullscreenController({
    root: root as unknown as HTMLElement,
    stage: stage as unknown as HTMLElement,
    zoom: zoom as unknown as HTMLElement,
    frame: frame as unknown as HTMLElement,
    hudTop: hudTop as unknown as HTMLElement,
    hudBot: hudBot as unknown as HTMLElement,
    navRow: navRow as unknown as HTMLElement,
    counter: counter as unknown as HTMLElement,
    kindBadge: kindBadge as unknown as HTMLElement,
    title: title as unknown as HTMLElement,
    closeBtn: closeBtn as unknown as HTMLButtonElement,
    prevBtn: prevBtn as unknown as HTMLButtonElement,
    nextBtn: nextBtn as unknown as HTMLButtonElement,
    strip: strip as unknown as HTMLElement,
    hint: hint as unknown as HTMLElement,
    rotateBtn: rotateBtn as unknown as HTMLButtonElement,
    compareBtn: compareBtn as unknown as HTMLButtonElement,
    zoomResetBtn: zoomResetBtn as unknown as HTMLButtonElement,
    zoomVal: zoomVal as unknown as HTMLElement,
    nativeFsBtn: nativeFsBtn as unknown as HTMLButtonElement,
    hudToggleBtn: hudToggleBtn as unknown as HTMLButtonElement,
  });
  return { ctrl, root, frame, hudTop, hudBot, rotateBtn, nativeFsBtn, hudToggleBtn, closeBtn };
}

function makeCard(media: MediaAsset[]): Card {
  return {
    id: "card:1",
    source: "sandbox",
    botName: "DesignBot",
    itemNumber: 1,
    title: "Media Card",
    gist: "",
    body: "",
    doneMeans: "",
    mode: "fixed",
    question: "Review media",
    choices: { right: null, left: null, up: null, down: null },
    media,
    links: [],
    status: "open",
    kind: "review",
    layers: { plain: false, decide: "Review", terms: [], original: "" },
    questions: [],
    risk: { irreversible: false, suspected: false },
  };
}

const IMAGE_ASSET: MediaAsset = { id: "img1", kind: "image", name: "photo.png", aspect: 16 / 9, url: "/api/media/img1" };
const VIDEO_ASSET: MediaAsset = { id: "vid1", kind: "video", name: "clip.mp4", aspect: 16 / 9, url: "/api/media/vid1" };
const AUDIO_ASSET: MediaAsset = { id: "aud1", kind: "audio", name: "memo.wav", aspect: 1, url: "/api/media/aud1" };

describe("Item #395 Media FullscreenController", () => {
  test("Pillar 1: native Fullscreen API enter, fullscreenchange sync, staged Esc, and close() exit cleanup", async () => {
    const { ctrl, root, nativeFsBtn } = makeViewer();
    const doc = document as unknown as Record<string, unknown>;
    let requestCalls = 0;
    let exitCalls = 0;
    doc.fullscreenEnabled = true;
    doc.fullscreenElement = null;
    (root as unknown as Record<string, unknown>).requestFullscreen = async () => {
      requestCalls++;
      doc.fullscreenElement = root;
      document.dispatchEvent(new MiniEvent("fullscreenchange") as unknown as Event);
    };
    doc.exitFullscreen = async () => {
      exitCalls++;
      doc.fullscreenElement = null;
      document.dispatchEvent(new MiniEvent("fullscreenchange") as unknown as Event);
    };

    ctrl.open(makeCard([VIDEO_ASSET, IMAGE_ASSET]), 0);
    expect(ctrl.isOpen).toBe(true);
    expect(root.dataset.fullscreen).toBe("off");
    expect(nativeFsBtn.getAttribute("aria-pressed")).toBe("false");

    // Enter native fullscreen
    const entered = await ctrl.toggleNativeFullscreen();
    expect(entered).toBe(true);
    expect(requestCalls).toBe(1);
    expect(ctrl.isNativeFullscreen).toBe(true);
    expect(root.dataset.fullscreen).toBe("native");
    expect(nativeFsBtn.getAttribute("aria-pressed")).toBe("true");
    const videoFsBtn = root.querySelector('[data-testid="fs-video-fullscreen"]')!;
    expect(videoFsBtn.getAttribute("aria-pressed")).toBe("true");

    // Staged Escape: 1st Esc exits native fullscreen, viewer stays open
    expect(ctrl.handleEscape()).toBe("exited-fullscreen");
    await Promise.resolve();
    expect(exitCalls).toBe(1);
    expect(ctrl.isOpen).toBe(true);
    expect(ctrl.isNativeFullscreen).toBe(false);
    expect(nativeFsBtn.getAttribute("aria-pressed")).toBe("false");
    expect(videoFsBtn.getAttribute("aria-pressed")).toBe("false");

    // Re-enter fullscreen and verify close() reliably calls exitFullscreen()
    await ctrl.toggleNativeFullscreen();
    expect(ctrl.isNativeFullscreen).toBe(true);
    ctrl.close();
    expect(ctrl.isOpen).toBe(false);
    expect(exitCalls).toBe(2);
    expect(doc.fullscreenElement).toBeNull();
    expect(root.dataset.fullscreen).toBe("off");
  });

  test("Pillar 1: graceful immersive fallback when Fullscreen API is unavailable or rejected (zero errors)", async () => {
    const { ctrl, root, nativeFsBtn } = makeViewer();
    const doc = document as unknown as Record<string, unknown>;
    doc.fullscreenEnabled = false;

    ctrl.open(makeCard([IMAGE_ASSET]), 0);
    await ctrl.toggleNativeFullscreen();
    expect(ctrl.isImmersiveFallback).toBe(true);
    expect(ctrl.isHudHidden).toBe(true);
    expect(root.dataset.fullscreen).toBe("fallback");
    expect(nativeFsBtn.getAttribute("aria-pressed")).toBe("true");

    // Toggle again exits fallback and restores HUD
    await ctrl.toggleNativeFullscreen();
    expect(ctrl.isImmersiveFallback).toBe(false);
    expect(ctrl.isHudHidden).toBe(false);
    expect(root.dataset.fullscreen).toBe("off");

    // Rejected requestFullscreen promise also falls back without unhandled rejection
    doc.fullscreenEnabled = true;
    (root as unknown as Record<string, unknown>).requestFullscreen = () => Promise.reject(new Error("NotAllowedError"));
    await ctrl.toggleNativeFullscreen();
    expect(ctrl.isImmersiveFallback).toBe(true);
    expect(ctrl.isHudHidden).toBe(true);

    // 1st Esc exits immersive fallback; 2nd Esc closes viewer
    expect(ctrl.handleEscape()).toBe("exited-fullscreen");
    expect(ctrl.isOpen).toBe(true);
    expect(ctrl.isImmersiveFallback).toBe(false);
    expect(ctrl.isHudHidden).toBe(false);
    expect(ctrl.handleEscape()).toBe("closed");
    expect(ctrl.isOpen).toBe(false);
  });

  test("Pillar 2: video and image default upright (0°) on all viewports; manual 縦横切替 toggles 0° ↔ 90° and resets on switch/reopen while audio hides rotate", () => {
    const { ctrl, root, frame, rotateBtn } = makeViewer();
    const g = globalThis as Record<string, unknown>;

    // Desktop landscape: starts upright, manual toggle rotates 90° with swapped bounds
    g.innerWidth = 1440;
    g.innerHeight = 900;
    ctrl.open(makeCard([VIDEO_ASSET, IMAGE_ASSET, AUDIO_ASSET]), 0);
    expect(rotateBtn.hidden).toBe(false);
    expect(ctrl.rotated).toBe(false);
    expect(root.dataset.rotated).toBe("false");
    expect(frame.classList.contains("rot")).toBe(false);
    expect(rotateBtn.getAttribute("aria-pressed")).toBe("false");

    ctrl.toggleRotate();
    expect(ctrl.rotated).toBe(true);
    expect(root.dataset.rotated).toBe("true");
    expect(frame.classList.contains("rot")).toBe(true);
    expect(rotateBtn.getAttribute("aria-pressed")).toBe("true");
    // Swapped bounds: width uses safe vertical height, height uses safe horizontal width
    expect(Number.parseInt(frame.style.getPropertyValue("--fs-rot-w"), 10)).toBe(900 - 68 - 108);
    expect(Number.parseInt(frame.style.getPropertyValue("--fs-rot-h"), 10)).toBe(1440 - 16);

    // Hiding HUD expands rotated video bounds to nearly full viewport
    ctrl.setHudHidden(true);
    expect(Number.parseInt(frame.style.getPropertyValue("--fs-rot-w"), 10)).toBe(900 - 16);
    expect(Number.parseInt(frame.style.getPropertyValue("--fs-rot-h"), 10)).toBe(1440 - 16);

    // Item #658: Portrait mobile & desktop viewports ALWAYS open landscape video & image upright (0°)
    for (const [vw, vh] of [
      [390, 844],
      [412, 780],
      [412, 915],
      [1280, 800],
      [1440, 900],
    ] as const) {
      g.innerWidth = vw;
      g.innerHeight = vh;
      for (const startIdx of [0, 1]) {
        ctrl.open(makeCard([VIDEO_ASSET, IMAGE_ASSET, AUDIO_ASSET]), startIdx);
        expect(ctrl.rotated).toBe(false);
        expect(root.dataset.rotated).toBe("false");
        expect(frame.classList.contains("rot")).toBe(false);
        expect(rotateBtn.hidden).toBe(false);
        expect(rotateBtn.getAttribute("aria-pressed")).toBe("false");
      }
    }

    // Portrait mobile (412×780): manual toggle rotates 90°, re-tap returns to 0°, slide switch resets to 0°, close+reopen resets to 0°
    g.innerWidth = 412;
    g.innerHeight = 780;
    ctrl.open(makeCard([VIDEO_ASSET, IMAGE_ASSET, AUDIO_ASSET]), 0);
    expect(ctrl.rotated).toBe(false);

    ctrl.toggleRotate();
    expect(ctrl.rotated).toBe(true);
    expect(root.dataset.rotated).toBe("true");
    expect(frame.classList.contains("rot")).toBe(true);
    expect(Number.parseInt(frame.style.getPropertyValue("--fs-rot-w"), 10)).toBe(780 - 68 - 108);
    expect(Number.parseInt(frame.style.getPropertyValue("--fs-rot-h"), 10)).toBe(412 - 16);

    // Re-tap toggles back to 0° upright
    ctrl.toggleRotate();
    expect(ctrl.rotated).toBe(false);
    expect(root.dataset.rotated).toBe("false");
    expect(frame.classList.contains("rot")).toBe(false);

    // Rotate again, then switch media -> resets to 0° upright
    ctrl.toggleRotate();
    expect(ctrl.rotated).toBe(true);
    ctrl.go(1);
    expect(ctrl.rotated).toBe(false);
    expect(root.dataset.rotated).toBe("false");
    expect(frame.classList.contains("rot")).toBe(false);

    // Rotate image, close viewer, reopen -> resets to 0° upright
    ctrl.toggleRotate();
    expect(ctrl.rotated).toBe(true);
    ctrl.close();
    expect(ctrl.rotated).toBe(false);
    expect(root.dataset.rotated).toBe("false");
    ctrl.open(makeCard([VIDEO_ASSET, IMAGE_ASSET, AUDIO_ASSET]), 1);
    expect(ctrl.rotated).toBe(false);
    expect(root.dataset.rotated).toBe("false");
    expect(frame.classList.contains("rot")).toBe(false);

    // Switching to audio hides rotate button and clears rotation
    ctrl.go(2);
    expect(rotateBtn.hidden).toBe(true);
    expect(ctrl.rotated).toBe(false);
    ctrl.close();
  });

  test("Item #658 R2: data-rot-compact toggles at safeH < 380 and close() resets #fsRotate ARIA state", () => {
    const { ctrl, frame, rotateBtn } = makeViewer();
    const g = globalThis as Record<string, unknown>;

    // Landscape phone (844×390): safeH = 390 - 68 - 108 = 214 < 380 -> data-rot-compact="true" only while rotated
    g.innerWidth = 844;
    g.innerHeight = 390;
    ctrl.open(makeCard([VIDEO_ASSET, IMAGE_ASSET]), 0);
    expect(ctrl.rotated).toBe(false);
    expect(frame.dataset.rotCompact).toBeUndefined();

    ctrl.toggleRotate();
    expect(ctrl.rotated).toBe(true);
    expect(frame.dataset.rotCompact).toBe("true");
    expect(rotateBtn.getAttribute("aria-pressed")).toBe("true");
    expect(rotateBtn.getAttribute("aria-label")).toBe("縦横切替（いま 90° 回転）");

    // Returning to upright removes data-rot-compact
    ctrl.toggleRotate();
    expect(ctrl.rotated).toBe(false);
    expect(frame.dataset.rotCompact).toBeUndefined();

    // Rotate again on landscape phone, then resize to portrait (safeH = 780 - 68 - 108 = 604 >= 380) -> clears data-rot-compact
    ctrl.toggleRotate();
    expect(frame.dataset.rotCompact).toBe("true");
    g.innerWidth = 412;
    g.innerHeight = 780;
    ctrl.toggleRotate(); // un-rotate
    ctrl.toggleRotate(); // rotate at 412×780
    expect(ctrl.rotated).toBe(true);
    expect(frame.dataset.rotCompact).toBeUndefined();

    // Resize back to landscape (780×412, safeH = 236 < 380) while rotated via open/toggle -> sets data-rot-compact, then close() clears it & resets #fsRotate ARIA
    g.innerWidth = 780;
    g.innerHeight = 412;
    ctrl.open(makeCard([VIDEO_ASSET]), 0);
    ctrl.toggleRotate();
    expect(frame.dataset.rotCompact).toBe("true");
    expect(rotateBtn.getAttribute("aria-pressed")).toBe("true");
    expect(rotateBtn.getAttribute("aria-label")).toBe("縦横切替（いま 90° 回転）");

    ctrl.close();
    expect(frame.dataset.rotCompact).toBeUndefined();
    expect(rotateBtn.getAttribute("aria-pressed")).toBe("false");
    expect(rotateBtn.getAttribute("aria-label")).toBe("縦横切替（いま 正立）");
  });

  test("Pillar 3: HUD toggle button, keyboard focusin recovery, and i18n JA/EN labels", () => {
    const { ctrl, root, hudTop, hudToggleBtn } = makeViewer();
    ctrl.open(makeCard([IMAGE_ASSET]), 0);
    expect(ctrl.isHudHidden).toBe(false);
    expect(root.dataset.hud).toBe("visible");
    expect(hudToggleBtn.getAttribute("aria-pressed")).toBe("false");
    expect(hudToggleBtn.getAttribute("aria-label")).toBe("ツールバーを隠す");

    hudToggleBtn.click();
    expect(ctrl.isHudHidden).toBe(true);
    expect(root.dataset.hud).toBe("hidden");
    expect(hudToggleBtn.getAttribute("aria-pressed")).toBe("true");
    expect(hudToggleBtn.getAttribute("aria-label")).toBe("ツールバーを表示");

    // Keyboard focus moving into HUD automatically restores visibility
    hudTop.dispatchEvent(new MiniEvent("focusin", { bubbles: true }));
    expect(ctrl.isHudHidden).toBe(false);
    expect(root.dataset.hud).toBe("visible");

    // English labels
    i18n.setLocale("en", { persist: false });
    ctrl.setHudHidden(true);
    expect(hudToggleBtn.getAttribute("aria-label")).toBe("Show controls");
    ctrl.setHudHidden(false);
    expect(hudToggleBtn.getAttribute("aria-label")).toBe("Hide controls");
    ctrl.close();
  });

  test("Keyboard shortcuts: f toggles fullscreen (ignored in input), h toggles HUD, Esc is staged", async () => {
    const { ctrl, root } = makeViewer();
    const doc = document as unknown as Record<string, unknown>;
    doc.fullscreenEnabled = true;
    doc.fullscreenElement = null;
    (root as unknown as Record<string, unknown>).requestFullscreen = async () => {
      doc.fullscreenElement = root;
      document.dispatchEvent(new MiniEvent("fullscreenchange") as unknown as Event);
    };
    doc.exitFullscreen = async () => {
      doc.fullscreenElement = null;
      document.dispatchEvent(new MiniEvent("fullscreenchange") as unknown as Event);
    };

    keyMod.bindDeckKeys({
      sheetOpen: () => false,
      closeTopSheet: () => {},
      drawer: { isOpen: false, close: () => {} },
      fs: ctrl,
      fx: { lockTick: () => {} } as unknown as import("../../src/client/fx").Fx,
      hasChoice: () => false,
      commit: () => {},
      openViewer: () => false,
      navigate: () => {},
      undo: () => {},
    });

    ctrl.open(makeCard([VIDEO_ASSET]), 0);

    // Typing 'f' inside an input must NOT toggle fullscreen
    const input = document.createElement("input") as unknown as MiniElement;
    document.body.appendChild(input as unknown as Node);
    const evInInput = new MiniEvent("keydown", { bubbles: true, key: "f" });
    input.dispatchEvent(evInInput);
    await Promise.resolve();
    expect(ctrl.isNativeFullscreen).toBe(false);

    // Pressing 'f' on the viewer toggles native fullscreen ON
    document.dispatchEvent(new MiniEvent("keydown", { bubbles: true, key: "f" }) as unknown as Event);
    await Promise.resolve();
    expect(ctrl.isNativeFullscreen).toBe(true);

    // Pressing 'h' toggles HUD
    document.dispatchEvent(new MiniEvent("keydown", { bubbles: true, key: "h" }) as unknown as Event);
    expect(ctrl.isHudHidden).toBe(true);
    document.dispatchEvent(new MiniEvent("keydown", { bubbles: true, key: "h" }) as unknown as Event);
    expect(ctrl.isHudHidden).toBe(false);

    // 1st Escape exits native fullscreen, keeping viewer open; immediate 2nd Escape closes viewer (no 180ms wait!)
    document.dispatchEvent(new MiniEvent("keydown", { bubbles: true, key: "Escape" }) as unknown as Event);
    await Promise.resolve();
    expect(ctrl.isOpen).toBe(true);
    expect(ctrl.isNativeFullscreen).toBe(false);

    document.dispatchEvent(new MiniEvent("keydown", { bubbles: true, key: "Escape" }) as unknown as Event);
    expect(ctrl.isOpen).toBe(false);
  });

  test("P2-2: browser-initiated fullscreenchange arms 180ms duplicate-Escape guard without breaking programmatic double-Esc", async () => {
    const { ctrl, root } = makeViewer();
    const doc = document as unknown as Record<string, unknown>;
    doc.fullscreenEnabled = true;
    doc.fullscreenElement = null;
    (root as unknown as Record<string, unknown>).requestFullscreen = async () => {
      doc.fullscreenElement = root;
      document.dispatchEvent(new MiniEvent("fullscreenchange") as unknown as Event);
    };
    doc.exitFullscreen = async () => {
      doc.fullscreenElement = null;
      document.dispatchEvent(new MiniEvent("fullscreenchange") as unknown as Event);
    };

    ctrl.open(makeCard([IMAGE_ASSET]), 0);
    await ctrl.toggleNativeFullscreen();
    expect(ctrl.isNativeFullscreen).toBe(true);

    // Case 1: Browser exits fullscreen FIRST (e.g. browser native Esc), then keydown Escape arrives within 180ms
    doc.fullscreenElement = null;
    document.dispatchEvent(new MiniEvent("fullscreenchange") as unknown as Event);
    expect(ctrl.isNativeFullscreen).toBe(false);
    expect(ctrl.handleEscape()).toBe("exited-fullscreen");
    expect(ctrl.isOpen).toBe(true);
    // Next Escape immediately closes the viewer
    expect(ctrl.handleEscape()).toBe("closed");
    expect(ctrl.isOpen).toBe(false);
  });

  test("P1-1: Compare Mode allows tap-to-restore HUD and exits immersive fallback while preserving normal slider interaction", async () => {
    const { ctrl, root, frame } = makeViewer();
    const doc = document as unknown as Record<string, unknown>;
    doc.fullscreenEnabled = false;
    const img2: MediaAsset = { id: "img2", kind: "image", name: "photo2.png", aspect: 16 / 9, url: "/api/media/img2" };

    ctrl.open(makeCard([IMAGE_ASSET, img2]), 0, { compare: true });
    expect(ctrl.isCompareMode).toBe(true);
    expect(ctrl.isHudHidden).toBe(false);
    // When HUD is visible in Compare Mode, stage taps never hide HUD
    expect(ctrl.canToggleHudByTap).toBe(false);

    // Hiding HUD via #fsHudToggle enables tap-to-restore in Compare Mode
    ctrl.setHudHidden(true);
    expect(ctrl.isHudHidden).toBe(true);
    expect(ctrl.canToggleHudByTap).toBe(true);

    // Restoring HUD via toggleHud() returns to visible and disables tap-hide
    ctrl.toggleHud();
    expect(ctrl.isHudHidden).toBe(false);
    expect(ctrl.canToggleHudByTap).toBe(false);

    // Immersive fallback (Fullscreen API unavailable) sets hudHidden + immersiveFallback;
    // restoring HUD via tap clears BOTH hudHidden and immersiveFallback cleanly.
    await ctrl.toggleNativeFullscreen();
    expect(ctrl.isImmersiveFallback).toBe(true);
    expect(ctrl.isHudHidden).toBe(true);
    expect(ctrl.canToggleHudByTap).toBe(true);
    expect(root.dataset.fullscreen).toBe("fallback");

    // Simulate pure tap on the compare image surface (pointerdown + pointerup without dragging)
    const slider = frame.querySelector('[data-testid="fs-compare-slider"]')!;
    const down = new MiniEvent("pointerdown", { bubbles: true }) as unknown as Record<string, unknown>;
    down.pointerId = 1;
    down.pointerType = "touch";
    down.clientX = 100;
    down.clientY = 100;
    slider.dispatchEvent(down as unknown as MiniEvent);
    const up = new MiniEvent("pointerup", { bubbles: true }) as unknown as Record<string, unknown>;
    up.pointerId = 1;
    up.pointerType = "touch";
    up.clientX = 101;
    up.clientY = 101;
    slider.dispatchEvent(up as unknown as MiniEvent);

    expect(ctrl.isHudHidden).toBe(false);
    expect(ctrl.isImmersiveFallback).toBe(false);
    expect(root.dataset.hud).toBe("visible");
    expect(root.dataset.fullscreen).toBe("off");
    ctrl.close();
  });

  test("P1-R2-1: 1-shot ghost-click guard blocks trailing pointer click on HUD restore, passes keyboard click, and disarms on next pointerdown", () => {
    const { ctrl, root } = makeViewer();
    ctrl.open(makeCard([VIDEO_ASSET]), 0);

    // Hide HUD, then restore via pointer tap -> arms 1-shot ghost-click guard
    ctrl.setHudHidden(true);
    expect(ctrl.isHudHidden).toBe(true);
    ctrl.toggleHudFromPointerTap();
    expect(ctrl.isHudHidden).toBe(false);

    // 1. Keyboard click (detail=0, zero coords) passes straight through without being cancelled
    const kbClick = new MiniEvent("click", { bubbles: true, detail: 0 });
    root.dispatchEvent(kbClick);
    expect(kbClick.defaultPrevented).toBe(false);

    // 2. Trailing compatibility pointer click (detail=1) is swallowed once and disarms the guard
    const ghostClick = new MiniEvent("click", { bubbles: true, detail: 1 });
    root.dispatchEvent(ghostClick);
    expect(ghostClick.defaultPrevented).toBe(true);
    expect(ghostClick.propagationStopped).toBe(true);

    // 3. Subsequent pointer click after guard disarmed passes through normally
    const normalClick = new MiniEvent("click", { bubbles: true, detail: 1 });
    root.dispatchEvent(normalClick);
    expect(normalClick.defaultPrevented).toBe(false);

    // 4. Next pointerdown immediately disarms the guard before the 400ms timer expires
    ctrl.setHudHidden(true);
    ctrl.toggleHudFromPointerTap();
    root.dispatchEvent(new MiniEvent("pointerdown", { bubbles: true }));
    const fastSecondTapClick = new MiniEvent("click", { bubbles: true, detail: 1 });
    root.dispatchEvent(fastSecondTapClick);
    expect(fastSecondTapClick.defaultPrevented).toBe(false);

    // 5. close() cleanly disarms any armed guard without leaking
    ctrl.setHudHidden(true);
    ctrl.toggleHudFromPointerTap();
    ctrl.close();
    const afterCloseClick = new MiniEvent("click", { bubbles: true, detail: 1 });
    root.dispatchEvent(afterCloseClick);
    expect(afterCloseClick.defaultPrevented).toBe(false);
  });
});
