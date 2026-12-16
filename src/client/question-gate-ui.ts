// Settings switch for the question gate: incomplete questions go back to their agent once before
// they reach the owner. The server owns the value; the row stays hidden until it has answered.

import type { QuestionGateResponse } from "../shared/types";
import { apiGet, apiPut } from "./api";
import { $ } from "./dom";
import type { Fx } from "./fx";
import { getLocale, t } from "./i18n";

export function initQuestionGateUi(fx: Fx): { sync: () => Promise<void> } {
  const row = $("settingsQuestionGate") as HTMLButtonElement;
  let state: QuestionGateResponse | null = null;
  let generation = 0;

  const render = () => {
    row.hidden = !state;
    if (!state) return;
    row.setAttribute("aria-checked", String(state.enabled));
    $("settingsQuestionGateLabel").textContent = state.enabled ? "ON" : "OFF";
    const n = state.stats.bounced;
    $("settingsQuestionGateHint").textContent = n > 0 ? t("settings.questionGateCount", { n: n.toLocaleString(getLocale()) }) : t("settings.questionGateHint");
  };

  const sync = async () => {
    const mine = ++generation;
    try {
      const next = await apiGet<QuestionGateResponse>("/api/question-gate", { signal: AbortSignal.timeout?.(8_000) });
      if (mine !== generation) return;
      state = next;
    } catch {
      if (mine !== generation) return;
      state = null;
    }
    render();
  };

  row.addEventListener("click", async () => {
    if (!state || row.disabled) return;
    const mine = ++generation;
    row.disabled = true;
    $("notifyFeedback").hidden = true;
    try {
      const next = await apiPut<QuestionGateResponse>("/api/question-gate", { enabled: !state.enabled });
      if (mine === generation) state = next;
      fx.lockTick();
      window.dispatchEvent(new CustomEvent("swipedeck:queue-refresh"));
    } catch {
      const feedback = $("notifyFeedback");
      feedback.textContent = t("settings.questionGateFailed");
      feedback.hidden = false;
    } finally {
      row.disabled = false;
      render();
    }
  });

  document.addEventListener("swipedeck:locale", render);
  return { sync };
}
