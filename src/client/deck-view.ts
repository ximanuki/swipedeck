// Small deck chrome renderers: the capsule dock state and the QUEUE ZERO panel. Text only.

import { avatarImg } from "./avatars";
import { $ } from "./dom";
import { t } from "./i18n";
import type { DeckState } from "./state";

/** The floating capsule dock: 戻す · 辞書 · 分からん · コメント (switching + confirm live inside #card). */
export function syncDock(canUndo: boolean, note: string | null): void {
  const dockUndo = $("dockUndo") as HTMLButtonElement;
  const dockComment = $("openNoteDock") as HTMLButtonElement;
  dockUndo.disabled = !canUndo;
  dockUndo.setAttribute("aria-disabled", String(!canUndo));
  if (note === null) {
    dockComment.disabled = true;
    dockComment.dataset.hasNote = "false";
    dockComment.setAttribute("aria-label", t("dock.commentAria"));
    return;
  }
  const hasNote = note.trim().length > 0;
  dockComment.disabled = false;
  dockComment.dataset.hasNote = String(hasNote);
  dockComment.setAttribute("aria-label", hasNote ? t("dock.commentDraftAria") : t("dock.commentAria"));
}

export function renderQueueZeroView(qzEl: HTMLElement, state: DeckState, loaded: boolean, awaitingBot: number): void {
  const empty = !state.current();
  qzEl.hidden = !empty || !loaded;
  if (!empty) return;
  $("qzDone").textContent = String(state.processed);
  $("qzCombo").textContent = String(state.maxCombo);
  $("qzSub").textContent = state.filterBot ? t("qz.filtered", { bot: state.filterBot }) : `${t("qz.all")}${awaitingBot ? t("qz.awaiting", { n: awaitingBot }) : ""}`;
  const faces = (state.filterBot ? state.bots.filter((b) => b.name === state.filterBot) : state.bots).slice(0, 6);
  $("qzBots").replaceChildren(...faces.map((b) => avatarImg(b.name, "bot-av-qz")));
}
