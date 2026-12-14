// Settings UI & server-sync controller for Bot / External Agent rail order and visibility.
// Keeps Settings sheet edits optimistic while serializing PUT /api/rail-prefs for phone <-> PC sync.

import {
  cloneRailPrefs,
  defaultRailPrefs,
  moveRailAgent,
  sanitizeRailPrefs,
  toggleRailAgentHidden,
  type RailPrefs,
} from "../shared/rail-prefs";
import { fetchRailPrefs, putRailPrefs } from "./api";
import { avatarImg } from "./avatars";
import type { Fx } from "./fx";
import { t } from "./i18n";
import { icon } from "./icons";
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
          // Only overwrite state if no newer local edit happened while this request was in flight.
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

  function moveAgent(agentName: string, delta: -1 | 1): void {
    const currentNames = deps.state.allRailEntries().map((e) => e.bot.name);
    const nextOrder = moveRailAgent(currentNames, agentName, delta);
    if (JSON.stringify(nextOrder) === JSON.stringify(currentNames)) return;
    commitLocal(nextOrder, deps.state.railPrefs.hidden);
    // Keep focus on the clicked directional button (or its sibling if now at boundary) for easy repeated taps.
    const act = delta < 0 ? "up" : "down";
    const sameBtn = listEl?.querySelector<HTMLButtonElement>(`[data-testid="rail-pref-${act}-${CSS.escape(agentName)}"]`);
    if (sameBtn && !sameBtn.disabled) {
      sameBtn.focus({ preventScroll: true });
    } else {
      const altAct = delta < 0 ? "down" : "up";
      const altBtn = listEl?.querySelector<HTMLButtonElement>(`[data-testid="rail-pref-${altAct}-${CSS.escape(agentName)}"]`);
      altBtn?.focus({ preventScroll: true });
    }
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

  function render(): void {
    if (!listEl) return;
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
    entries.forEach((entry, index) => {
      const { bot, count, origin, hidden, temporarilyVisible, offline } = entry;
      const row = document.createElement("div");
      row.className = "rp-row";
      row.setAttribute("role", "listitem");
      row.setAttribute("data-testid", `rail-pref-row-${bot.name}`);
      row.dataset.agent = bot.name;
      row.dataset.origin = origin;
      row.dataset.hidden = String(hidden);
      row.dataset.tempVisible = String(temporarilyVisible);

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

      const controls = document.createElement("div");
      controls.className = "rp-controls";

      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "rp-move-btn";
      upBtn.dataset.rpAct = "up";
      upBtn.dataset.agent = bot.name;
      upBtn.setAttribute("data-testid", `rail-pref-up-${bot.name}`);
      upBtn.setAttribute("aria-label", t("railPrefs.moveUp", { agent: bot.name }));
      upBtn.title = t("railPrefs.moveUp", { agent: bot.name });
      upBtn.disabled = index === 0;
      upBtn.appendChild(icon("swipeUp"));

      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = "rp-move-btn";
      downBtn.dataset.rpAct = "down";
      downBtn.dataset.agent = bot.name;
      downBtn.setAttribute("data-testid", `rail-pref-down-${bot.name}`);
      downBtn.setAttribute("aria-label", t("railPrefs.moveDown", { agent: bot.name }));
      downBtn.title = t("railPrefs.moveDown", { agent: bot.name });
      downBtn.disabled = index === entries.length - 1;
      downBtn.appendChild(icon("swipeDown"));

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

      controls.append(upBtn, downBtn, toggleBtn);
      row.append(info, controls);
      frag.appendChild(row);
    });

    listEl.appendChild(frag);
  }

  listEl?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-rp-act]");
    if (!btn || btn.disabled) return;
    const agent = btn.dataset.agent;
    if (!agent) return;
    if (btn.dataset.rpAct === "up") moveAgent(agent, -1);
    else if (btn.dataset.rpAct === "down") moveAgent(agent, 1);
    else if (btn.dataset.rpAct === "toggle") toggleAgent(agent);
  });

  listEl?.addEventListener("keydown", (e) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    const row = (e.target as HTMLElement).closest<HTMLElement>(".rp-row");
    const agent = row?.dataset.agent;
    if (!agent) return;
    e.preventDefault();
    moveAgent(agent, e.key === "ArrowUp" ? -1 : 1);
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
