// Settings UI & server-sync controller for Bot / Agent rail order, visibility, display name, and avatar image.
// Supports touch & mouse drag-and-drop via Pointer Events on a dedicated 44x44px left-edge grip handle
// (preserving native vertical sheet scroll everywhere else), ArrowUp/ArrowDown keyboard reorder,
// and an inline per-row editor for customizing display names and square-cropped avatar images.

import {
  cloneOverrides,
  cloneRailPrefs,
  defaultRailPrefs,
  normalizeAgentKey,
  RAIL_AVATAR_MAX_BYTES,
  RAIL_DISPLAY_NAME_MAX,
  reorderRailGroup,
  reorderRailSettingsList,
  sanitizeDisplayName,
  sanitizeRailPrefs,
  toggleRailAgentHidden,
  toggleRailAgentPinned,
  type RailAgentOverride,
  type RailDisplayEntry,
  type RailPrefs,
} from "../shared/rail-prefs";
import { orderByNewestMessage, orderPinnedFirst } from "../shared/rail-recent";
import { pickerAccept } from "./android-app";
import { ApiError, deleteRailAvatar, fetchRailPrefs, putRailPrefs, uploadRailAvatar } from "./api";
import {
  avatarImg,
  avatarUrl,
  hasCustomAgentAvatar,
  resolveAgentDisplayName,
  setDemoLocalAvatar,
} from "./avatars";
import type { Fx } from "./fx";
import { t } from "./i18n";
import { formatAgentLiveness } from "./liveness";
import { pinGlyph } from "./rail-pins";
import type { DeckState } from "./state";

export interface RailPrefsUiDeps {
  state: DeckState;
  fx: Fx;
  /** True in isolated demo preview: server persists rail prefs in memory (zero disk writes). */
  isDemo?: () => boolean;
  /** Returns latest message timestamps per agent so Settings matches the top rail's recency order. */
  getLastAtByAgent?: () => Readonly<Record<string, number>> | undefined;
  onChange: () => void;
  /** Invoked on save failure so callers can surface errors even while Settings is closed. */
  onSaveError?: (message: string) => void;
}

export interface RailPrefsUiController {
  render(): void;
  syncFromServer(): Promise<void>;
  applyQueuePrefs(raw: unknown): void;
  togglePin(agentName: string): void;
  reorder(shown: string[], from: string, to: string): void;
}

interface DragRowMetric {
  el: HTMLElement;
  top: number;
  height: number;
  mid: number;
}

interface DragSession {
  pointerId: number;
  handle: HTMLButtonElement;
  row: HTMLElement;
  agent: string;
  startNames: string[];
  startIndex: number;
  currentIndex: number;
  startY: number;
  listTop: number;
  rows: DragRowMetric[];
  indicator: HTMLElement;
}

const AVATAR_RESIZE_MAX_PX = 256;

/** Crisp 6-dot tactile grip handle icon (DOM NS only, zero innerHTML). */
function gripIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "rp-grip-icon");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "currentColor");
  for (const cx of ["9", "15"]) {
    for (const cy of ["6.5", "12", "17.5"]) {
      const dot = document.createElementNS(ns, "circle");
      dot.setAttribute("cx", cx);
      dot.setAttribute("cy", cy);
      dot.setAttribute("r", "1.65");
      svg.appendChild(dot);
    }
  }
  return svg;
}

/** Minimal pencil edit icon (DOM NS only, zero innerHTML). */
function pencilIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "rp-edit-icon");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", "M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z");
  svg.appendChild(p);
  return svg;
}

function isRejectedAvatarFile(file: File): boolean {
  const mime = (file.type || "").toLowerCase();
  const name = (file.name || "").toLowerCase();
  if (mime === "image/svg+xml" || mime === "image/gif" || mime.startsWith("text/")) return true;
  if (/\.(svg|svgz|html?|gif|txt|js|json)$/i.test(name)) return true;
  if (mime && mime !== "image/png" && mime !== "image/jpeg" && mime !== "image/jpg" && mime !== "image/webp") return true;
  return false;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("read_failed")));
    reader.onerror = () => reject(new Error("read_failed"));
    reader.readAsDataURL(blob);
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), mime, quality);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Center-crops and scales mobile photos to at most 256x256 (WebP, fallback PNG) so 3-8MB phone
 * camera photos upload quickly and cleanly. Falls back safely to the original raster file when
 * canvas decoding is unavailable. Server-side magic-byte checks remain the final authority.
 */
async function prepareAvatarUpload(file: File): Promise<{ ok: true; blob: Blob; filename: string } | { ok: false; errorKey: string }> {
  if (isRejectedAvatarFile(file)) return { ok: false, errorKey: "railPrefs.avatarInvalid" };
  if (file.size === 0) return { ok: false, errorKey: "railPrefs.avatarInvalid" };

  try {
    let source: ImageBitmap | HTMLImageElement;
    let sw = 0;
    let sh = 0;
    let cleanup = () => {};

    if (typeof createImageBitmap === "function") {
      const bmp = await createImageBitmap(file);
      source = bmp;
      sw = bmp.width;
      sh = bmp.height;
      cleanup = () => bmp.close();
    } else if (typeof Image !== "undefined" && typeof URL.createObjectURL === "function") {
      const url = URL.createObjectURL(file);
      cleanup = () => URL.revokeObjectURL(url);
      source = await new Promise<HTMLImageElement>((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error("decode_failed"));
        im.src = url;
      });
      sw = source.naturalWidth;
      sh = source.naturalHeight;
    } else {
      throw new Error("no_decoder");
    }

    try {
      if (sw > 0 && sh > 0 && typeof document !== "undefined") {
        const side = Math.min(sw, sh);
        const sx = Math.floor((sw - side) / 2);
        const sy = Math.floor((sh - side) / 2);
        const target = Math.max(1, Math.min(AVATAR_RESIZE_MAX_PX, side));
        const canvas = document.createElement("canvas");
        canvas.width = target;
        canvas.height = target;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(source, sx, sy, side, side, 0, 0, target, target);
          const webp = await canvasToBlob(canvas, "image/webp", 0.9);
          if (webp && webp.size > 0 && webp.size <= RAIL_AVATAR_MAX_BYTES && webp.type === "image/webp") {
            return { ok: true, blob: webp, filename: "avatar.webp" };
          }
          const png = await canvasToBlob(canvas, "image/png");
          if (png && png.size > 0 && png.size <= RAIL_AVATAR_MAX_BYTES) {
            return { ok: true, blob: png, filename: "avatar.png" };
          }
        }
      }
    } finally {
      cleanup();
    }
  } catch {
    /* fall through to original file fallback */
  }

  if (file.size > RAIL_AVATAR_MAX_BYTES) return { ok: false, errorKey: "railPrefs.avatarTooLarge" };
  return { ok: true, blob: file, filename: file.name || "avatar.png" };
}

export function initRailPrefsUi(deps: RailPrefsUiDeps): RailPrefsUiController {
  const listEl = document.getElementById("railPrefsList");
  const iconOnlyBtn = document.getElementById("railIconOnlyToggle") as HTMLButtonElement | null;
  const iconOnlyLabel = document.getElementById("railIconOnlyLabel");
  const resetBtn = document.getElementById("railPrefsReset") as HTMLButtonElement | null;
  const statusEl = document.getElementById("railPrefsStatus");

  let lastConfirmed: RailPrefs = defaultRailPrefs();
  let saveInFlight = false;
  let queuedPayload: { order: string[]; hidden: string[]; pinned: string[]; iconOnly: boolean; overrides?: Record<string, RailAgentOverride> } | null = null;
  let editGeneration = 0;
  let statusTimer: number | null = null;
  let lastRenderKey = "";
  let activeDrag: DragSession | null = null;
  let deferredRender = false;
  let expandedAgent: string | null = null;
  let draftName: string | null = null;
  let editError = "";
  let avatarBusy = false;

  const isDemoMode = () => deps.isDemo?.() === true;

  /** Effective Settings list order matching the top rail: pinned first in pin order, then normal group. */
  function displayedEntries(): RailDisplayEntry[] {
    const entries = deps.state.allRailEntries();
    const sorted = deps.state.railPrefs.order.length
      ? entries
      : orderByNewestMessage(entries, (e) => e.bot.name, deps.getLastAtByAgent?.());
    return orderPinnedFirst(sorted, (e) => e.bot.name, deps.state.railPrefs.pinned);
  }

  function syncPinNote(): void {
    if (!listEl) return;
    let note = document.getElementById("railPinNote");
    if (!note) {
      note = document.createElement("p");
      note.id = "railPinNote";
      note.className = "rp-intro rp-pin-note";
      document.querySelector("#pref-rail .rp-intro")?.after(note);
    }
    note.replaceChildren(pinGlyph("rp-pin-note-icon"), document.createTextNode(t("railPrefs.pinNote")));
  }
  syncPinNote();

  function setStatus(message: string, isError = false, autoClearMs = 2400): void {
    if (!statusEl) return;
    if (statusTimer !== null) {
      window.clearTimeout(statusTimer);
      statusTimer = null;
    }
    statusEl.textContent = message;
    statusEl.dataset.state = isError ? "error" : message ? "ok" : "";
    if (message && autoClearMs > 0) {
      statusTimer = window.setTimeout(() => {
        statusTimer = null;
        if (statusEl.textContent === message) {
          statusEl.textContent = "";
          statusEl.dataset.state = "";
        }
      }, autoClearMs);
    }
  }

  function applyPrefs(next: RailPrefs, confirmed: boolean, forceRender = false): void {
    if (confirmed) lastConfirmed = cloneRailPrefs(next);
    deps.state.setRailPrefs(next);
    deps.onChange();
    lastRenderKey = "";
    render(forceRender);
  }

  async function flushSave(): Promise<void> {
    if (saveInFlight) return;
    saveInFlight = true;
    try {
      while (queuedPayload) {
        const payload = queuedPayload;
        queuedPayload = null;
        const sentGen = editGeneration;
        const res = await putRailPrefs(payload);
        const clean = sanitizeRailPrefs(res.prefs);
        if (clean.ok) {
          lastConfirmed = cloneRailPrefs(clean.prefs);
          if (sentGen === editGeneration && !queuedPayload) {
            const cur = deps.state.railPrefs;
            const unchanged =
              JSON.stringify(cur.order) === JSON.stringify(clean.prefs.order) &&
              JSON.stringify(cur.hidden) === JSON.stringify(clean.prefs.hidden) &&
              JSON.stringify(cur.pinned) === JSON.stringify(clean.prefs.pinned) &&
              (cur.iconOnly === true) === (clean.prefs.iconOnly === true) &&
              JSON.stringify(cur.overrides ?? null) === JSON.stringify(clean.prefs.overrides ?? null);
            deps.state.setRailPrefs(clean.prefs);
            if (!unchanged) {
              deps.onChange();
              lastRenderKey = "";
              render();
            }
          }
        }
      }
      setStatus(t("railPrefs.saved"), false, 2000);
    } catch {
      queuedPayload = null;
      deps.state.setRailPrefs(lastConfirmed);
      deps.onChange();
      lastRenderKey = "";
      render();
      const errMsg = t("railPrefs.saveError");
      setStatus(errMsg, true, 4000);
      deps.onSaveError?.(errMsg);
    } finally {
      saveInFlight = false;
    }
  }

  function commitLocal(
    order: string[],
    hidden: string[],
    pinned: string[],
    opts: { iconOnly?: boolean; overrides?: Record<string, RailAgentOverride>; includeOverrides?: boolean; statusMsg?: string } = {},
  ): void {
    editGeneration++;
    const nextIconOnly = opts.iconOnly !== undefined ? opts.iconOnly : deps.state.railPrefs.iconOnly === true;
    const nextOverrides = opts.includeOverrides ? cloneOverrides(opts.overrides) : cloneOverrides(deps.state.railPrefs.overrides);
    const optimistic: RailPrefs = {
      v: 1,
      order: order.slice(),
      hidden: hidden.slice(),
      pinned: pinned.slice(),
      iconOnly: nextIconOnly,
      ...(nextOverrides ? { overrides: nextOverrides } : {}),
      updatedAt: Date.now(),
    };
    applyPrefs(optimistic, false);
    deps.fx.lockTick();
    if (opts.statusMsg) setStatus(opts.statusMsg, false, 2000);
    queuedPayload = {
      order: optimistic.order,
      hidden: optimistic.hidden,
      pinned: optimistic.pinned,
      iconOnly: nextIconOnly,
      ...(opts.includeOverrides ? { overrides: nextOverrides ?? {} } : {}),
    };
    void flushSave();
  }

  function focusHandle(agentName: string): void {
    const handle = listEl?.querySelector<HTMLButtonElement>(`[data-testid="rail-pref-handle-${CSS.escape(agentName)}"]`);
    handle?.focus({ preventScroll: true });
  }

  function moveAgentByStep(agentName: string, delta: -1 | 1): void {
    const currentNames = displayedEntries().map((e) => e.bot.name);
    const key = normalizeAgentKey(agentName);
    const fromIdx = currentNames.findIndex((n) => normalizeAgentKey(n) === key);
    if (fromIdx < 0) return;
    const next = reorderRailSettingsList(deps.state.railPrefs, currentNames, fromIdx, fromIdx + delta);
    if (!next) return;
    commitLocal(next.order, deps.state.railPrefs.hidden, next.pinned);
    focusHandle(agentName);
  }

  function toggleAgent(agentName: string): void {
    const nextHidden = toggleRailAgentHidden(deps.state.railPrefs.hidden, agentName);
    commitLocal(deps.state.railPrefs.order, nextHidden, deps.state.railPrefs.pinned);
    const btn = listEl?.querySelector<HTMLButtonElement>(`[data-testid="rail-pref-toggle-${CSS.escape(agentName)}"]`);
    btn?.focus({ preventScroll: true });
  }

  function reorder(shown: string[], from: string, to: string): void {
    const prefs = deps.state.railPrefs;
    const next = reorderRailGroup(prefs, shown, from, to);
    if (next) commitLocal(next.order, prefs.hidden, next.pinned);
  }

  function togglePin(agentName: string): void {
    const nextPinned = toggleRailAgentPinned(deps.state.railPrefs.pinned, agentName);
    commitLocal(deps.state.railPrefs.order, deps.state.railPrefs.hidden, nextPinned);
  }

  function toggleIconOnly(): void {
    const nextIconOnly = deps.state.railPrefs.iconOnly !== true;
    commitLocal(deps.state.railPrefs.order, deps.state.railPrefs.hidden, deps.state.railPrefs.pinned, {
      iconOnly: nextIconOnly,
    });
    iconOnlyBtn?.focus({ preventScroll: true });
  }

  /** Resets order, visibility, pins & icon-only mode; preserves per-agent displayName and custom avatar overrides. */
  function resetOrderAndVisibility(): void {
    commitLocal([], [], [], { iconOnly: false, statusMsg: t("railPrefs.resetDone") });
  }

  // -------------------------------------------------------------------------
  // Inline Editor: Display Name & Custom Avatar
  // -------------------------------------------------------------------------
  function toggleEditor(agentName: string): void {
    editError = "";
    if (expandedAgent === agentName) {
      expandedAgent = null;
      draftName = null;
    } else {
      expandedAgent = agentName;
      const ov = deps.state.railPrefs.overrides?.[normalizeAgentKey(agentName)];
      draftName = ov?.displayName ?? "";
    }
    lastRenderKey = "";
    render(true);
    if (expandedAgent) {
      const input = listEl?.querySelector<HTMLInputElement>(`[data-testid="rail-pref-name-input-${CSS.escape(agentName)}"]`);
      input?.focus({ preventScroll: true });
    }
  }

  function saveDisplayName(agentName: string, rawInput: string): void {
    const cleaned = sanitizeDisplayName(rawInput);
    const key = normalizeAgentKey(agentName);
    const nextOverrides = cloneOverrides(deps.state.railPrefs.overrides) ?? {};
    const existing = nextOverrides[key] ?? {};
    if (cleaned && cleaned !== agentName) {
      nextOverrides[key] = { ...existing, displayName: cleaned };
    } else if (existing.avatarId) {
      nextOverrides[key] = { avatarId: existing.avatarId, ...(existing.avatarUpdatedAt ? { avatarUpdatedAt: existing.avatarUpdatedAt } : {}) };
    } else {
      delete nextOverrides[key];
    }
    editError = "";
    expandedAgent = null;
    draftName = null;
    commitLocal(deps.state.railPrefs.order, deps.state.railPrefs.hidden, deps.state.railPrefs.pinned, {
      overrides: nextOverrides,
      includeOverrides: true,
      statusMsg: t("railPrefs.overrideSaved"),
    });
  }

  async function handleAvatarSelected(agentName: string, file: File): Promise<void> {
    if (avatarBusy) return;
    avatarBusy = true;
    editError = "";
    lastRenderKey = "";
    render(true);
    try {
      const prepared = await prepareAvatarUpload(file);
      if (!prepared.ok) {
        editError = t(prepared.errorKey);
        return;
      }
      if (isDemoMode()) {
        const dataUrl = await blobToDataUrl(prepared.blob);
        setDemoLocalAvatar(agentName, dataUrl);
        deps.fx.lockTick();
        deps.onChange();
        setStatus(t("railPrefs.avatarSaved"), false, 2000);
        return;
      }
      const res = await uploadRailAvatar(agentName, prepared.blob, prepared.filename);
      const clean = sanitizeRailPrefs(res.prefs);
      if (clean.ok) {
        editGeneration++;
        applyPrefs(clean.prefs, true, true);
        deps.fx.lockTick();
        setStatus(t("railPrefs.avatarSaved"), false, 2000);
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 413) editError = t("railPrefs.avatarTooLarge");
      else if (e instanceof ApiError && (e.status === 415 || e.status === 400)) editError = t("railPrefs.avatarInvalid");
      else editError = t("railPrefs.saveError");
    } finally {
      avatarBusy = false;
      lastRenderKey = "";
      render(true);
    }
  }

  async function handleAvatarReset(agentName: string): Promise<void> {
    if (avatarBusy) return;
    avatarBusy = true;
    editError = "";
    try {
      if (isDemoMode()) {
        setDemoLocalAvatar(agentName, null);
        deps.fx.lockTick();
        deps.onChange();
        setStatus(t("railPrefs.avatarReset"), false, 2000);
        return;
      }
      const res = await deleteRailAvatar(agentName);
      const clean = sanitizeRailPrefs(res.prefs);
      if (clean.ok) {
        editGeneration++;
        applyPrefs(clean.prefs, true, true);
        deps.fx.lockTick();
        setStatus(t("railPrefs.avatarReset"), false, 2000);
      }
    } catch {
      editError = t("railPrefs.saveError");
    } finally {
      avatarBusy = false;
      lastRenderKey = "";
      render(true);
    }
  }

  function resetSingleAgentOverride(agentName: string): void {
    const key = normalizeAgentKey(agentName);
    if (isDemoMode()) {
      setDemoLocalAvatar(agentName, null);
    }
    const nextOverrides = cloneOverrides(deps.state.railPrefs.overrides) ?? {};
    delete nextOverrides[key];
    editError = "";
    expandedAgent = null;
    draftName = null;
    commitLocal(deps.state.railPrefs.order, deps.state.railPrefs.hidden, deps.state.railPrefs.pinned, {
      overrides: nextOverrides,
      includeOverrides: true,
      statusMsg: t("railPrefs.overrideReset"),
    });
  }

  // -------------------------------------------------------------------------
  // Pointer Events Drag & Drop (Android touch + desktop mouse)
  // -------------------------------------------------------------------------
  function computeTargetIndex(drag: DragSession, dy: number): number {
    const startMetric = drag.rows[drag.startIndex]!;
    const dragCenter = startMetric.mid + dy;
    let nextIndex = drag.startIndex;
    if (dragCenter < startMetric.mid) {
      for (let i = drag.startIndex - 1; i >= 0; i--) {
        if (dragCenter < drag.rows[i]!.mid) nextIndex = i;
        else break;
      }
    } else {
      for (let i = drag.startIndex + 1; i < drag.rows.length; i++) {
        if (dragCenter > drag.rows[i]!.mid) nextIndex = i;
        else break;
      }
    }
    return nextIndex;
  }

  function updateDragVisuals(drag: DragSession, dy: number, nextIndex: number): void {
    const first = drag.rows[0]!;
    const last = drag.rows[drag.rows.length - 1]!;
    const start = drag.rows[drag.startIndex]!;
    const minDy = first.top - start.top - 6;
    const maxDy = last.top + last.height - (start.top + start.height) + 6;
    const clampedDy = Math.max(minDy, Math.min(maxDy, dy));

    drag.row.style.transform = `translate3d(0, ${clampedDy}px, 0)`;

    const shiftH = start.height;
    for (let i = 0; i < drag.rows.length; i++) {
      if (i === drag.startIndex) continue;
      const item = drag.rows[i]!;
      let offset = 0;
      if (drag.startIndex < nextIndex && i > drag.startIndex && i <= nextIndex) offset = -shiftH;
      else if (drag.startIndex > nextIndex && i >= nextIndex && i < drag.startIndex) offset = shiftH;
      item.el.style.transform = offset ? `translate3d(0, ${offset}px, 0)` : "";
    }

    if (nextIndex === drag.startIndex) {
      drag.indicator.hidden = true;
    } else {
      const targetMetric = drag.rows[nextIndex]!;
      const y =
        nextIndex < drag.startIndex
          ? targetMetric.top - drag.listTop
          : targetMetric.top + targetMetric.height - drag.listTop - 2;
      drag.indicator.hidden = false;
      drag.indicator.style.transform = `translate3d(0, ${Math.max(0, Math.round(y))}px, 0)`;
    }
  }

  function finishDrag(commit: boolean): void {
    const drag = activeDrag;
    if (!drag) return;
    activeDrag = null;

    window.removeEventListener("pointermove", onWindowPointerMove);
    window.removeEventListener("pointerup", onWindowPointerUp);
    window.removeEventListener("pointercancel", onWindowPointerCancel);
    window.removeEventListener("keydown", onWindowDragKeyDown, { capture: true });

    try {
      if (drag.handle.hasPointerCapture?.(drag.pointerId)) {
        drag.handle.releasePointerCapture(drag.pointerId);
      }
    } catch {
      /* ignore if capture already released */
    }

    listEl?.classList.remove("is-dragging-list");
    drag.row.classList.remove("is-dragging");
    drag.handle.removeAttribute("aria-grabbed");
    for (const r of drag.rows) r.el.style.transform = "";
    drag.indicator.remove();

    const changed = commit && drag.currentIndex !== drag.startIndex;
    if (changed) {
      const next = reorderRailSettingsList(deps.state.railPrefs, drag.startNames, drag.startIndex, drag.currentIndex);
      if (next) {
        deferredRender = false;
        commitLocal(next.order, deps.state.railPrefs.hidden, next.pinned);
        focusHandle(drag.agent);
        return;
      }
    }

    if (deferredRender) {
      deferredRender = false;
      lastRenderKey = "";
      render();
    }
  }

  function onWindowPointerMove(e: PointerEvent): void {
    const drag = activeDrag;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dy = e.clientY - drag.startY;
    const nextIndex = computeTargetIndex(drag, dy);
    if (nextIndex !== drag.currentIndex) {
      drag.currentIndex = nextIndex;
      deps.fx.vibrate(4);
    }
    updateDragVisuals(drag, dy, nextIndex);
  }

  function onWindowPointerUp(e: PointerEvent): void {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    finishDrag(true);
  }

  function onWindowPointerCancel(e: PointerEvent): void {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    finishDrag(false);
  }

  function onWindowDragKeyDown(e: KeyboardEvent): void {
    if (!activeDrag) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      finishDrag(false);
    }
  }

  function startDrag(e: PointerEvent, handle: HTMLButtonElement): void {
    if (!listEl || activeDrag) return;
    if (!e.isPrimary) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;

    const agent = handle.dataset.agent;
    if (!agent) return;

    // Close any open inline editor cleanly before measuring row positions for drag.
    if (expandedAgent) {
      expandedAgent = null;
      draftName = null;
      editError = "";
      lastRenderKey = "";
      render(true);
      const freshHandle = listEl.querySelector<HTMLButtonElement>(`[data-testid="rail-pref-handle-${CSS.escape(agent)}"]`);
      if (!freshHandle) return;
      handle = freshHandle;
    }

    const row = handle.closest<HTMLElement>(".rp-row");
    if (!row) return;

    const rowEls = [...listEl.querySelectorAll<HTMLElement>(".rp-row")];
    if (rowEls.length < 2) return;
    const startIndex = rowEls.indexOf(row);
    if (startIndex < 0) return;

    e.preventDefault();
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic test PointerEvents without active browser capture still work via window listeners */
    }

    const listRect = listEl.getBoundingClientRect();
    const rows: DragRowMetric[] = rowEls.map((el) => {
      const r = el.getBoundingClientRect();
      return { el, top: r.top, height: r.height, mid: r.top + r.height / 2 };
    });

    const indicator = document.createElement("div");
    indicator.className = "rp-drop-indicator";
    indicator.setAttribute("aria-hidden", "true");
    indicator.hidden = true;
    listEl.appendChild(indicator);

    listEl.classList.add("is-dragging-list");
    row.classList.add("is-dragging");
    handle.setAttribute("aria-grabbed", "true");

    activeDrag = {
      pointerId: e.pointerId,
      handle,
      row,
      agent,
      startNames: rowEls.map((r) => r.dataset.agent ?? ""),
      startIndex,
      currentIndex: startIndex,
      startY: e.clientY,
      listTop: listRect.top,
      rows,
      indicator,
    };

    window.addEventListener("pointermove", onWindowPointerMove);
    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerCancel);
    window.addEventListener("keydown", onWindowDragKeyDown, { capture: true });
  }

  function render(force = false): void {
    if (!listEl) return;
    if (activeDrag) {
      deferredRender = true;
      return;
    }
    // Never wipe an active display-name text input on passive background re-renders while typing.
    if (
      !force &&
      expandedAgent &&
      document.activeElement instanceof HTMLInputElement &&
      document.activeElement.type === "text" &&
      listEl.contains(document.activeElement)
    ) {
      return;
    }

    syncPinNote();
    const iconOnly = deps.state.railPrefs.iconOnly === true;
    if (iconOnlyBtn) iconOnlyBtn.setAttribute("aria-checked", String(iconOnly));
    if (iconOnlyLabel) iconOnlyLabel.textContent = iconOnly ? "ON" : "OFF";
    const entries = displayedEntries();
    const hasResettable =
      deps.state.railPrefs.order.length > 0 ||
      deps.state.railPrefs.hidden.length > 0 ||
      deps.state.railPrefs.pinned.length > 0 ||
      iconOnly;
    if (resetBtn) {
      resetBtn.disabled = !hasResettable;
    }

    const renderKey = JSON.stringify([
      document.documentElement.lang,
      hasResettable,
      iconOnly,
      expandedAgent,
      editError,
      avatarBusy,
      entries.map((e) => [
        e.bot.name,
        resolveAgentDisplayName(e.bot.name),
        avatarUrl(e.bot.name),
        hasCustomAgentAvatar(e.bot.name),
        e.count,
        e.hidden,
        e.pinned,
        e.temporarilyVisible,
        e.offline,
        formatAgentLiveness(e.bot, deps.state.clockOffsetMs)?.liveness ?? "",
        formatAgentLiveness(e.bot, deps.state.clockOffsetMs)?.text ?? "",
      ]),
    ]);
    if (renderKey === lastRenderKey) return;
    lastRenderKey = renderKey;

    const focusedTestId =
      document.activeElement instanceof HTMLElement && listEl.contains(document.activeElement)
        ? document.activeElement.getAttribute("data-testid")
        : null;

    listEl.replaceChildren();
    if (!entries.length) {
      const empty = document.createElement("div");
      empty.className = "rp-empty";
      empty.setAttribute("data-testid", "rail-prefs-empty");
      empty.textContent = t("railPrefs.empty");
      listEl.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    const canReorder = entries.length > 1;
    entries.forEach((entry) => {
      const { bot, count, hidden, pinned, temporarilyVisible, offline } = entry;
      const displayName = resolveAgentDisplayName(bot.name);
      const key = normalizeAgentKey(bot.name);
      const ov = deps.state.railPrefs.overrides?.[key];
      const customAvatar = hasCustomAgentAvatar(bot.name);
      const hasCustomOverride = !!(ov?.displayName || customAvatar);
      const isExpanded = expandedAgent === bot.name;

      const row = document.createElement("div");
      row.className = "rp-row" + (isExpanded ? " is-editing" : "");
      row.setAttribute("role", "listitem");
      row.setAttribute("data-testid", `rail-pref-row-${bot.name}`);
      row.dataset.agent = bot.name;
      row.dataset.hidden = String(hidden);
      row.dataset.pinned = String(pinned);
      row.dataset.tempVisible = String(temporarilyVisible);

      const mainLine = document.createElement("div");
      mainLine.className = "rp-row-main";

      const handle = document.createElement("button");
      handle.type = "button";
      handle.className = "rp-handle";
      handle.dataset.rpAct = "drag";
      handle.dataset.agent = bot.name;
      handle.setAttribute("data-testid", `rail-pref-handle-${bot.name}`);
      handle.setAttribute("aria-label", t("railPrefs.dragHandle", { agent: displayName }));
      handle.setAttribute("aria-roledescription", t("railPrefs.sortableHandle"));
      handle.title = t("railPrefs.dragHandle", { agent: displayName });
      handle.disabled = !canReorder;
      handle.appendChild(gripIcon());

      const info = document.createElement("div");
      info.className = "rp-info";
      info.appendChild(avatarImg(bot.name, "bot-av-mini"));

      const textWrap = document.createElement("div");
      textWrap.className = "rp-text";

      const nameEl = document.createElement("span");
      nameEl.className = "rp-name";
      nameEl.textContent = displayName;
      textWrap.appendChild(nameEl);

      const meta = document.createElement("div");
      meta.className = "rp-meta";
      if (temporarilyVisible) {
        const tempBadge = document.createElement("span");
        tempBadge.className = "rp-temp-badge";
        tempBadge.setAttribute("data-testid", `rail-pref-temp-${bot.name}`);
        tempBadge.textContent = t("railPrefs.tempVisible");
        meta.appendChild(tempBadge);
      } else if (count > 0) {
        const pendingEl = document.createElement("span");
        pendingEl.className = "rp-sub";
        pendingEl.textContent = t("railPrefs.pending", { n: count });
        meta.appendChild(pendingEl);
      } else if (offline) {
        const offEl = document.createElement("span");
        offEl.className = "rp-sub";
        offEl.textContent = t("rail.status.offline");
        meta.appendChild(offEl);
      }
      if (meta.childElementCount > 0) textWrap.appendChild(meta);

      info.appendChild(textWrap);

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "rp-edit-trigger";
      editBtn.dataset.rpAct = "edit";
      editBtn.dataset.agent = bot.name;
      editBtn.setAttribute("data-testid", `rail-pref-edit-${bot.name}`);
      editBtn.setAttribute("aria-expanded", String(isExpanded));
      editBtn.setAttribute("aria-label", t("railPrefs.editAgent", { agent: displayName }));
      editBtn.title = t("railPrefs.editAgent", { agent: displayName });
      editBtn.appendChild(pencilIcon());

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "rp-toggle-btn";
      toggleBtn.setAttribute("role", "switch");
      toggleBtn.setAttribute("aria-checked", String(!hidden));
      toggleBtn.setAttribute("aria-label", t("railPrefs.toggleVisibility", { agent: displayName }));
      toggleBtn.dataset.rpAct = "toggle";
      toggleBtn.dataset.agent = bot.name;
      toggleBtn.setAttribute("data-testid", `rail-pref-toggle-${bot.name}`);
      const track = document.createElement("span");
      track.className = "st-switch";
      track.setAttribute("aria-hidden", "true");
      const knob = document.createElement("span");
      knob.className = "st-switch-knob";
      track.appendChild(knob);
      toggleBtn.appendChild(track);

      if (pinned && !temporarilyVisible) {
        const pinTag = document.createElement("span");
        pinTag.className = "rp-pin-tag";
        pinTag.append(pinGlyph("rp-pin-tag-icon"), document.createTextNode(t("railPrefs.pinnedTag")));
        meta.prepend(pinTag);
        if (meta.parentNode !== textWrap) textWrap.appendChild(meta);
      }

      const pinBtn = document.createElement("button");
      pinBtn.type = "button";
      pinBtn.className = "rp-pin-btn";
      pinBtn.dataset.rpAct = "pin";
      pinBtn.dataset.agent = bot.name;
      pinBtn.setAttribute("data-testid", `rail-pref-pin-${bot.name}`);
      pinBtn.setAttribute("aria-pressed", String(pinned));
      const pinLabel = t(pinned ? "railPrefs.unpinAgent" : "railPrefs.pinAgent", { agent: displayName });
      pinBtn.setAttribute("aria-label", pinLabel);
      pinBtn.title = pinLabel;
      pinBtn.appendChild(pinGlyph("rp-pin-icon"));

      mainLine.append(handle, info, pinBtn, editBtn, toggleBtn);
      row.appendChild(mainLine);

      const live = formatAgentLiveness(bot, deps.state.clockOffsetMs);
      if (live) {
        const liveRow = document.createElement("div");
        liveRow.className = "rp-liveness-row";
        const liveEl = document.createElement("span");
        liveEl.className = "rp-liveness";
        liveEl.dataset.liveness = live.liveness;
        liveEl.setAttribute("data-testid", `rail-pref-liveness-${bot.name}`);
        const liveDot = document.createElement("span");
        liveDot.className = "rp-liveness-dot";
        liveDot.setAttribute("aria-hidden", "true");
        const liveText = document.createElement("span");
        liveText.className = "rp-liveness-text";
        liveText.textContent = live.text;
        liveEl.append(liveDot, liveText);
        liveRow.appendChild(liveEl);
        row.appendChild(liveRow);
      }

      if (isExpanded) {
        const editor = document.createElement("div");
        editor.className = "rp-editor";
        editor.setAttribute("data-testid", `rail-pref-editor-${bot.name}`);

        const avatarRow = document.createElement("div");
        avatarRow.className = "rp-edit-avatar-row";
        const preview = avatarImg(bot.name, "rp-edit-preview");
        preview.setAttribute("data-testid", `rail-pref-avatar-preview-${bot.name}`);

        const fileInput = document.createElement("input");
        fileInput.type = "file";
        fileInput.accept = pickerAccept("image/png,image/jpeg,image/webp");
        fileInput.hidden = true; // the button beside it is the one to reach
        fileInput.setAttribute("data-testid", `rail-pref-avatar-input-${bot.name}`);
        fileInput.addEventListener("change", () => {
          const picked = fileInput.files?.[0];
          fileInput.value = "";
          if (picked) void handleAvatarSelected(bot.name, picked);
        });

        const pickBtn = document.createElement("button");
        pickBtn.type = "button";
        pickBtn.className = "rp-edit-btn";
        pickBtn.setAttribute("data-testid", `rail-pref-avatar-pick-${bot.name}`);
        pickBtn.disabled = avatarBusy;
        pickBtn.textContent = t("railPrefs.changeAvatar");
        pickBtn.addEventListener("click", () => fileInput.click());

        avatarRow.append(preview, fileInput, pickBtn);

        if (customAvatar) {
          const resetAvBtn = document.createElement("button");
          resetAvBtn.type = "button";
          resetAvBtn.className = "rp-edit-btn";
          resetAvBtn.setAttribute("data-testid", `rail-pref-avatar-reset-${bot.name}`);
          resetAvBtn.disabled = avatarBusy;
          resetAvBtn.textContent = t("railPrefs.resetAvatar");
          resetAvBtn.addEventListener("click", () => void handleAvatarReset(bot.name));
          avatarRow.appendChild(resetAvBtn);
        }

        const field = document.createElement("label");
        field.className = "rp-edit-field";
        const lbl = document.createElement("span");
        lbl.className = "rp-edit-label";
        lbl.textContent = t("railPrefs.editNameLabel");

        const nameInput = document.createElement("input");
        nameInput.type = "text";
        nameInput.className = "rp-name-input";
        nameInput.maxLength = RAIL_DISPLAY_NAME_MAX;
        nameInput.autocomplete = "off";
        nameInput.placeholder = t("railPrefs.editNamePlaceholder", { agent: bot.name });
        nameInput.value = draftName ?? (ov?.displayName ?? "");
        nameInput.setAttribute("data-testid", `rail-pref-name-input-${bot.name}`);
        nameInput.addEventListener("input", () => {
          draftName = nameInput.value;
        });
        nameInput.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" && !ev.isComposing) {
            ev.preventDefault();
            saveDisplayName(bot.name, nameInput.value);
          } else if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            expandedAgent = null;
            draftName = null;
            editError = "";
            lastRenderKey = "";
            render(true);
          }
        });
        field.append(lbl, nameInput);

        editor.append(avatarRow, field);

        if (ov?.displayName) {
          const origHint = document.createElement("p");
          origHint.className = "rp-edit-orig";
          origHint.textContent = t("railPrefs.editOriginalId", { agent: bot.name });
          editor.appendChild(origHint);
        }

        if (editError) {
          const errEl = document.createElement("p");
          errEl.className = "rp-edit-error";
          errEl.setAttribute("role", "alert");
          errEl.setAttribute("data-testid", `rail-pref-edit-error-${bot.name}`);
          errEl.textContent = editError;
          editor.appendChild(errEl);
        }

        const actions = document.createElement("div");
        actions.className = "rp-edit-actions";

        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "rp-edit-btn rp-edit-save";
        saveBtn.setAttribute("data-testid", `rail-pref-edit-save-${bot.name}`);
        saveBtn.textContent = t("railPrefs.saveEdit");
        saveBtn.addEventListener("click", () => saveDisplayName(bot.name, nameInput.value));

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "rp-edit-btn";
        cancelBtn.setAttribute("data-testid", `rail-pref-edit-cancel-${bot.name}`);
        cancelBtn.textContent = t("railPrefs.cancelEdit");
        cancelBtn.addEventListener("click", () => {
          expandedAgent = null;
          draftName = null;
          editError = "";
          lastRenderKey = "";
          render(true);
        });

        actions.append(saveBtn, cancelBtn);

        if (hasCustomOverride) {
          const resetOneBtn = document.createElement("button");
          resetOneBtn.type = "button";
          resetOneBtn.className = "rp-edit-btn rp-edit-reset-one";
          resetOneBtn.setAttribute("data-testid", `rail-pref-edit-reset-${bot.name}`);
          resetOneBtn.textContent = t("railPrefs.resetAgent");
          resetOneBtn.addEventListener("click", () => resetSingleAgentOverride(bot.name));
          actions.appendChild(resetOneBtn);
        }

        editor.appendChild(actions);
        row.appendChild(editor);
      }

      frag.appendChild(row);
    });

    listEl.appendChild(frag);
    if (focusedTestId) {
      listEl.querySelector<HTMLElement>(`[data-testid="${CSS.escape(focusedTestId)}"]`)?.focus({ preventScroll: true });
    }
  }

  listEl?.addEventListener("pointerdown", (e) => {
    const handle = (e.target as HTMLElement).closest<HTMLButtonElement>(".rp-handle");
    if (!handle || handle.disabled) return;
    startDrag(e, handle);
  });

  listEl?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-rp-act="toggle"], [data-rp-act="edit"], [data-rp-act="pin"]');
    if (!btn || btn.disabled) return;
    const agent = btn.dataset.agent;
    if (!agent) return;
    if (btn.dataset.rpAct === "toggle") toggleAgent(agent);
    else if (btn.dataset.rpAct === "edit") toggleEditor(agent);
    else if (btn.dataset.rpAct === "pin") {
      togglePin(agent);
      listEl?.querySelector<HTMLButtonElement>(`[data-testid="rail-pref-pin-${CSS.escape(agent)}"]`)?.focus({ preventScroll: true });
    }
  });

  listEl?.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    const handle = (e.target as HTMLElement).closest<HTMLButtonElement>(".rp-handle");
    const row = (e.target as HTMLElement).closest<HTMLElement>(".rp-row");
    const agent = handle?.dataset.agent ?? (e.altKey ? row?.dataset.agent : undefined);
    if (!agent) return;
    e.preventDefault();
    moveAgentByStep(agent, e.key === "ArrowUp" ? -1 : 1);
  });

  iconOnlyBtn?.addEventListener("click", () => {
    toggleIconOnly();
  });

  resetBtn?.addEventListener("click", () => {
    if (resetBtn.disabled) return;
    resetOrderAndVisibility();
  });

  async function syncFromServer(): Promise<void> {
    const startedGen = editGeneration;
    try {
      const res = await fetchRailPrefs();
      if (saveInFlight || queuedPayload || startedGen !== editGeneration) return;
      const clean = sanitizeRailPrefs(res.prefs);
      if (!clean.ok) return;
      if (lastConfirmed.updatedAt > 0 && clean.prefs.updatedAt > 0 && clean.prefs.updatedAt < lastConfirmed.updatedAt) {
        return;
      }
      applyPrefs(clean.prefs, true);
    } catch {
      /* keep current in-memory prefs if server fetch fails transiently */
    }
  }

  function applyQueuePrefs(raw: unknown): void {
    if (saveInFlight || queuedPayload) return;
    const clean = sanitizeRailPrefs(raw);
    if (!clean.ok) return;
    if (lastConfirmed.updatedAt > 0 && clean.prefs.updatedAt > 0 && clean.prefs.updatedAt < lastConfirmed.updatedAt) {
      return;
    }
    const same =
      clean.prefs.updatedAt === lastConfirmed.updatedAt &&
      JSON.stringify(clean.prefs.order) === JSON.stringify(lastConfirmed.order) &&
      JSON.stringify(clean.prefs.hidden) === JSON.stringify(lastConfirmed.hidden) &&
      JSON.stringify(clean.prefs.pinned) === JSON.stringify(lastConfirmed.pinned) &&
      (clean.prefs.iconOnly === true) === (lastConfirmed.iconOnly === true) &&
      JSON.stringify(clean.prefs.overrides ?? null) === JSON.stringify(lastConfirmed.overrides ?? null);
    lastConfirmed = cloneRailPrefs(clean.prefs);
    deps.state.setRailPrefs(clean.prefs);
    if (!same) {
      lastRenderKey = "";
      render();
    }
  }

  return { render, syncFromServer, applyQueuePrefs, togglePin, reorder };
}
