// Settings UI & server-sync controller for Bot / External Agent rail order and visibility.
// Supports touch & mouse drag-and-drop via Pointer Events on a dedicated 44x44px left-edge grip
// handle (preserving vertical sheet scroll everywhere else), plus ArrowUp/ArrowDown keyboard reorder.

import {
  cloneRailPrefs,
  defaultRailPrefs,
  moveRailAgent,
  reorderRailAgent,
  sanitizeRailPrefs,
  toggleRailAgentHidden,
  type RailPrefs,
} from "../shared/rail-prefs";
import { fetchRailPrefs, putRailPrefs } from "./api";
import { avatarImg } from "./avatars";
import type { Fx } from "./fx";
import { t } from "./i18n";
import type { DeckState } from "./state";

export interface RailPrefsUiDeps {
  state: DeckState;
  fx: Fx;
  onChange: () => void;
}

export interface RailPrefsUiController {
  render(): void;
  syncFromServer(): Promise<void>;
  applyQueuePrefs(raw: unknown): void;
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
  moved: boolean;
}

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

export function initRailPrefsUi(deps: RailPrefsUiDeps): RailPrefsUiController {
  const listEl = document.getElementById("railPrefsList");
  const resetBtn = document.getElementById("railPrefsReset") as HTMLButtonElement | null;
  const statusEl = document.getElementById("railPrefsStatus");

  let lastConfirmed: RailPrefs = defaultRailPrefs();
  let saveInFlight = false;
  let queuedPayload: { order: string[]; hidden: string[] } | null = null;
  let editGeneration = 0;
  let statusTimer: number | null = null;
  let lastRenderKey = "";
  let activeDrag: DragSession | null = null;
  let deferredRender = false;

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

  function applyPrefs(next: RailPrefs, confirmed: boolean): void {
    if (confirmed) lastConfirmed = cloneRailPrefs(next);
    deps.state.setRailPrefs(next);
    deps.onChange();
    render();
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
            deps.state.setRailPrefs(clean.prefs);
            deps.onChange();
            render();
          }
        }
      }
      setStatus(t("railPrefs.saved"), false, 2000);
    } catch {
      queuedPayload = null;
      deps.state.setRailPrefs(lastConfirmed);
      deps.onChange();
      render();
      setStatus(t("railPrefs.saveError"), true, 4000);
    } finally {
      saveInFlight = false;
    }
  }

  function commitLocal(order: string[], hidden: string[], statusMsg?: string): void {
    editGeneration++;
    const optimistic: RailPrefs = { v: 1, order: order.slice(), hidden: hidden.slice(), updatedAt: Date.now() };
    applyPrefs(optimistic, false);
    deps.fx.lockTick();
    if (statusMsg) setStatus(statusMsg, false, 2000);
    queuedPayload = { order: optimistic.order, hidden: optimistic.hidden };
    void flushSave();
  }

  function focusHandle(agentName: string): void {
    const handle = listEl?.querySelector<HTMLButtonElement>(`[data-testid="rail-pref-handle-${CSS.escape(agentName)}"]`);
    handle?.focus({ preventScroll: true });
  }

  function moveAgentByStep(agentName: string, delta: -1 | 1): void {
    const currentNames = deps.state.allRailEntries().map((e) => e.bot.name);
    const nextOrder = moveRailAgent(currentNames, agentName, delta);
    if (JSON.stringify(nextOrder) === JSON.stringify(currentNames)) return;
    commitLocal(nextOrder, deps.state.railPrefs.hidden);
    focusHandle(agentName);
  }

  function toggleAgent(agentName: string): void {
    const nextHidden = toggleRailAgentHidden(deps.state.railPrefs.hidden, agentName);
    commitLocal(deps.state.railPrefs.order, nextHidden);
    const btn = listEl?.querySelector<HTMLButtonElement>(`[data-testid="rail-pref-toggle-${CSS.escape(agentName)}"]`);
    btn?.focus({ preventScroll: true });
  }

  function resetAll(): void {
    commitLocal([], [], t("railPrefs.resetDone"));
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

    // Position the crisp insertion indicator line at the active target slot boundary.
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
    window.removeEventListener("keydown", onWindowDragKeyDown);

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
      const nextOrder = reorderRailAgent(drag.startNames, drag.startIndex, drag.currentIndex);
      if (JSON.stringify(nextOrder) !== JSON.stringify(drag.startNames)) {
        deferredRender = false;
        commitLocal(nextOrder, deps.state.railPrefs.hidden);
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
    if (!drag.moved && Math.abs(dy) >= 3) drag.moved = true;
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

    const row = handle.closest<HTMLElement>(".rp-row");
    const agent = handle.dataset.agent;
    if (!row || !agent) return;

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
      moved: false,
    };

    window.addEventListener("pointermove", onWindowPointerMove);
    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerCancel);
    window.addEventListener("keydown", onWindowDragKeyDown, { capture: true });
  }

  function render(): void {
    if (!listEl) return;
    if (activeDrag) {
      deferredRender = true;
      return;
    }
    const entries = deps.state.allRailEntries();
    const hasCustom = deps.state.railPrefs.order.length > 0 || deps.state.railPrefs.hidden.length > 0;
    if (resetBtn) {
      resetBtn.disabled = !hasCustom;
    }

    const renderKey = JSON.stringify([
      document.documentElement.lang,
      hasCustom,
      entries.map((e) => [e.bot.name, e.origin, e.count, e.hidden, e.temporarilyVisible, e.offline, e.bot.avatarUrl]),
    ]);
    if (renderKey === lastRenderKey) return;
    lastRenderKey = renderKey;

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
      const { bot, count, origin, hidden, temporarilyVisible, offline } = entry;
      const row = document.createElement("div");
      row.className = "rp-row";
      row.setAttribute("role", "listitem");
      row.setAttribute("data-testid", `rail-pref-row-${bot.name}`);
      row.dataset.agent = bot.name;
      row.dataset.origin = origin;
      row.dataset.hidden = String(hidden);
      row.dataset.tempVisible = String(temporarilyVisible);

      const handle = document.createElement("button");
      handle.type = "button";
      handle.className = "rp-handle";
      handle.dataset.rpAct = "drag";
      handle.dataset.agent = bot.name;
      handle.setAttribute("data-testid", `rail-pref-handle-${bot.name}`);
      handle.setAttribute("aria-label", t("railPrefs.dragHandle", { agent: bot.name }));
      handle.setAttribute("aria-roledescription", t("railPrefs.sortableHandle"));
      handle.title = t("railPrefs.dragHandle", { agent: bot.name });
      handle.disabled = !canReorder;
      handle.appendChild(gripIcon());

      const info = document.createElement("div");
      info.className = "rp-info";
      info.appendChild(avatarImg(bot.name, "bot-av-mini"));

      const textWrap = document.createElement("div");
      textWrap.className = "rp-text";

      const nameEl = document.createElement("span");
      nameEl.className = "rp-name";
      nameEl.textContent = bot.name;

      const meta = document.createElement("div");
      meta.className = "rp-meta";

      const originTag = document.createElement("span");
      originTag.className = "rp-origin";
      originTag.dataset.origin = origin;
      originTag.textContent = t(origin === "external" ? "railPrefs.origin.external" : "railPrefs.origin.orca");
      meta.appendChild(originTag);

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

      textWrap.append(nameEl, meta);
      info.appendChild(textWrap);

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "rp-toggle-btn";
      toggleBtn.setAttribute("role", "switch");
      toggleBtn.setAttribute("aria-checked", String(!hidden));
      toggleBtn.setAttribute("aria-label", t("railPrefs.toggleVisibility", { agent: bot.name }));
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

      row.append(handle, info, toggleBtn);
      frag.appendChild(row);
    });

    listEl.appendChild(frag);
  }

  listEl?.addEventListener("pointerdown", (e) => {
    const handle = (e.target as HTMLElement).closest<HTMLButtonElement>(".rp-handle");
    if (!handle || handle.disabled) return;
    startDrag(e, handle);
  });

  listEl?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-rp-act="toggle"]');
    if (!btn || btn.disabled) return;
    const agent = btn.dataset.agent;
    if (agent) toggleAgent(agent);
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

  resetBtn?.addEventListener("click", () => {
    if (resetBtn.disabled) return;
    resetAll();
  });

  async function syncFromServer(): Promise<void> {
    const startedGen = editGeneration;
    try {
      const res = await fetchRailPrefs();
      if (saveInFlight || queuedPayload || startedGen !== editGeneration) return;
      const clean = sanitizeRailPrefs(res.prefs);
      if (!clean.ok) return;
      applyPrefs(clean.prefs, true);
    } catch {
      /* keep current in-memory prefs if server fetch fails transiently */
    }
  }

  function applyQueuePrefs(raw: unknown): void {
    if (saveInFlight || queuedPayload) return;
    const clean = sanitizeRailPrefs(raw);
    if (!clean.ok) return;
    const same =
      clean.prefs.updatedAt === lastConfirmed.updatedAt &&
      JSON.stringify(clean.prefs.order) === JSON.stringify(lastConfirmed.order) &&
      JSON.stringify(clean.prefs.hidden) === JSON.stringify(lastConfirmed.hidden);
    lastConfirmed = cloneRailPrefs(clean.prefs);
    deps.state.setRailPrefs(clean.prefs);
    if (!same) render();
  }

  return { render, syncFromServer, applyQueuePrefs };
}
