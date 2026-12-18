// Settings UI controller for U3 owner notification preferences:
//   - Q6: Lock-screen / notification title & excerpt preview toggle (default OFF)
//   - Q7: Pending card batch threshold (default 1 = instant) + max wait minutes (shown when >= 2)
//   - Q9: Per-agent notification mute list (opt-out; default [] = all agents notify)
//
// Works independently of Web Push capability (including Android APK WebView / browsers without PushManager).

import {
  cloneNotifySettings,
  defaultNotifySettings,
  isAgentMuted,
  normalizeNotifyAgentKey,
  type NotifySettings,
  type NotifySettingsPatch,
} from "../shared/notify";
import { fetchNotifySettings, putNotifySettings } from "./api";
import type { Fx } from "./fx";
import { t } from "./i18n";
import { icon } from "./icons";
import type { DeckState } from "./state";

export interface NotifyPrefsUiDeps {
  state: DeckState;
  fx: Fx;
  displayName: (agent: string) => string;
  /** Called whenever settings change locally or sync from the server (for in-page batch re-evaluation). */
  onChange?: () => void;
}

export interface NotifyPrefsUiController {
  syncFromServer: () => Promise<void>;
  render: () => void;
  current: () => NotifySettings;
}

export function initNotifyPrefsUi(deps: NotifyPrefsUiDeps): NotifyPrefsUiController {
  const panel = document.getElementById("notifyPrefsPanel");
  const previewBtn = document.getElementById("notifyPreviewToggle") as HTMLButtonElement | null;
  const previewLabel = document.getElementById("notifyPreviewLabel");
  const batchSeg = document.getElementById("notifyBatchSeg");
  const batchWaitRow = document.getElementById("notifyBatchWaitRow");
  const waitSeg = document.getElementById("notifyWaitSeg");
  const muteCount = document.getElementById("notifyMuteCount");
  const muteList = document.getElementById("notifyMuteList");
  const statusEl = document.getElementById("notifyPrefsStatus");

  let settings: NotifySettings = defaultNotifySettings();
  let generation = 0;
  let errorText: string | null = null;

  const collectAgents = (): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const bot of deps.state.bots) {
      const name = bot.name.trim();
      const key = normalizeNotifyAgentKey(name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
    const extraMuted: string[] = [];
    for (const m of settings.mutedAgents) {
      const name = m.trim();
      const key = normalizeNotifyAgentKey(name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      extraMuted.push(name);
    }
    extraMuted.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    return [...out, ...extraMuted];
  };

  const render = (): void => {
    if (!panel) return;
    if (previewBtn) {
      previewBtn.setAttribute("aria-checked", String(settings.showPreview));
    }
    if (previewLabel) {
      previewLabel.textContent = settings.showPreview ? "ON" : "OFF";
    }
    if (batchSeg) {
      const btns = [...batchSeg.querySelectorAll<HTMLButtonElement>("[data-batch-threshold]")];
      const hasMatch = btns.some((btn) => Number(btn.dataset.batchThreshold) === settings.batchThreshold);
      btns.forEach((btn, idx) => {
        const val = Number(btn.dataset.batchThreshold);
        const active = val === settings.batchThreshold;
        btn.setAttribute("aria-checked", String(active));
        // Keep the first radio focusable when an API-saved value falls outside the UI presets.
        btn.tabIndex = active || (!hasMatch && idx === 0) ? 0 : -1;
      });
    }
    if (batchWaitRow) {
      batchWaitRow.hidden = settings.batchThreshold < 2;
    }
    if (waitSeg) {
      const btns = [...waitSeg.querySelectorAll<HTMLButtonElement>("[data-batch-wait]")];
      const hasMatch = btns.some((btn) => Number(btn.dataset.batchWait) === settings.batchMaxWaitMin);
      btns.forEach((btn, idx) => {
        const val = Number(btn.dataset.batchWait);
        const active = val === settings.batchMaxWaitMin;
        btn.setAttribute("aria-checked", String(active));
        btn.tabIndex = active || (!hasMatch && idx === 0) ? 0 : -1;
      });
    }
    if (muteCount) {
      const n = settings.mutedAgents.length;
      muteCount.textContent = n > 0 ? t("notifyPrefs.muteCount", { n }) : t("notifyPrefs.muteAllOn");
      muteCount.dataset.active = String(n > 0);
    }
    if (muteList) {
      const agents = collectAgents();
      muteList.replaceChildren();
      if (agents.length === 0) {
        const empty = document.createElement("span");
        empty.className = "ns-empty";
        empty.textContent = t("notifyPrefs.muteEmpty");
        muteList.appendChild(empty);
      } else {
        for (const agent of agents) {
          const muted = isAgentMuted(agent, settings.mutedAgents);
          const label = deps.displayName(agent);
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "ns-chip";
          chip.dataset.muteAgent = agent;
          chip.dataset.testid = `notify-mute-chip-${normalizeNotifyAgentKey(agent).replace(/[^a-z0-9_-]+/g, "-")}`;
          chip.setAttribute("aria-pressed", String(muted));
          chip.setAttribute("aria-label", t("notifyPrefs.muteChipAria", { name: label }));
          const mark = icon(muted ? "bellOff" : "bell");
          mark.classList.add("ns-chip-icon");
          const text = document.createElement("span");
          text.className = "ns-chip-label";
          text.textContent = label;
          chip.append(mark, text);
          muteList.appendChild(chip);
        }
      }
    }
    if (statusEl) {
      statusEl.hidden = !errorText;
      statusEl.textContent = errorText ?? "";
    }
  };

  const applyPatch = async (patch: NotifySettingsPatch): Promise<void> => {
    const prev = cloneNotifySettings(settings);
    const mine = ++generation;
    errorText = null;
    settings = {
      ...settings,
      ...(patch.showPreview !== undefined ? { showPreview: patch.showPreview } : {}),
      ...(patch.batchThreshold !== undefined ? { batchThreshold: patch.batchThreshold } : {}),
      ...(patch.batchMaxWaitMin !== undefined ? { batchMaxWaitMin: patch.batchMaxWaitMin } : {}),
      ...(patch.mutedAgents !== undefined ? { mutedAgents: patch.mutedAgents.slice() } : {}),
    };
    render();
    deps.onChange?.();
    deps.fx.lockTick();
    try {
      const res = await putNotifySettings(patch);
      if (mine !== generation) return;
      settings = cloneNotifySettings(res.settings);
      errorText = null;
    } catch {
      if (mine !== generation) return;
      settings = prev;
      errorText = t("notifyPrefs.saveFailed");
    }
    render();
    deps.onChange?.();
  };

  const syncFromServer = async (): Promise<void> => {
    const mine = ++generation;
    try {
      const res = await fetchNotifySettings();
      if (mine !== generation) return;
      settings = cloneNotifySettings(res.settings);
      errorText = null;
      render();
      deps.onChange?.();
    } catch {
      // Keep current in-memory defaults without throwing in restricted WebViews.
      if (mine === generation) render();
    }
  };

  const wireSegArrows = (seg: HTMLElement, attr: string, onPick: (btn: HTMLButtonElement) => void): void => {
    seg.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const opts = [...seg.querySelectorAll<HTMLButtonElement>(`[${attr}]`)];
      if (!opts.length) return;
      const at = Math.max(0, opts.findIndex((o) => o.getAttribute("aria-checked") === "true"));
      const next = opts[(at + step + opts.length) % opts.length]!;
      onPick(next);
      next.focus();
    });
  };

  previewBtn?.addEventListener("click", () => {
    void applyPatch({ showPreview: !settings.showPreview });
  });

  if (batchSeg) {
    const pickThreshold = (btn: HTMLButtonElement) => {
      const val = Number(btn.dataset.batchThreshold);
      if (!Number.isSafeInteger(val) || val < 1 || val === settings.batchThreshold) return;
      void applyPatch({ batchThreshold: val });
    };
    batchSeg.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-batch-threshold]");
      if (btn) pickThreshold(btn);
    });
    wireSegArrows(batchSeg, "data-batch-threshold", pickThreshold);
  }

  if (waitSeg) {
    const pickWait = (btn: HTMLButtonElement) => {
      const val = Number(btn.dataset.batchWait);
      if (!Number.isSafeInteger(val) || val < 1 || val === settings.batchMaxWaitMin) return;
      void applyPatch({ batchMaxWaitMin: val });
    };
    waitSeg.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-batch-wait]");
      if (btn) pickWait(btn);
    });
    wireSegArrows(waitSeg, "data-batch-wait", pickWait);
  }

  muteList?.addEventListener("click", (e) => {
    const chip = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-mute-agent]");
    const agent = chip?.dataset.muteAgent?.trim();
    if (!agent) return;
    const key = normalizeNotifyAgentKey(agent);
    const exists = settings.mutedAgents.some((m) => normalizeNotifyAgentKey(m) === key);
    const nextMuted = exists
      ? settings.mutedAgents.filter((m) => normalizeNotifyAgentKey(m) !== key)
      : [...settings.mutedAgents, agent];
    void applyPatch({ mutedAgents: nextMuted });
  });

  document.addEventListener("swipedeck:locale", render);
  render();

  return {
    syncFromServer,
    render,
    current: () => cloneNotifySettings(settings),
  };
}
