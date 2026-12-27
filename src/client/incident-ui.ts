// 違和感: one small button beside the comment box that logs the card (and whatever is typed, word for word)
// to the owner's incident file. It is not an answer: the card, the draft and the bot are left as they are.
// While the server has no incident file, the button does not exist.

import type { IncidentPayload } from "../shared/types";
import { guardDoublePress } from "./double-press";
import { t } from "./i18n";
import { payloadTarget, type TargetSnapshot } from "./target";

export interface IncidentUi {
  setEnabled(on: boolean): void;
  /** The comment sheet opened for `target`. */
  opened(target: TargetSnapshot | null): void;
  /** The words in the box may have changed (typed or dictated). */
  edited(): void;
}

export function initIncidentUi(row: HTMLElement, input: HTMLTextAreaElement, post: (p: IncidentPayload) => Promise<unknown>): IncidentUi {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "voice-btn incident-btn";
  btn.setAttribute("data-testid", "incident-btn");
  btn.setAttribute("data-i18n", "incident.button");
  btn.setAttribute("data-i18n-aria", "incident.aria");
  const note = document.createElement("span");
  note.className = "incident-note";
  note.setAttribute("role", "status");
  note.setAttribute("data-testid", "incident-note");

  let target: TargetSnapshot | null = null;
  /** Raised whenever the sheet or the words change: an older request no longer reports here. */
  let turn = 0;
  /** What was in the box at the last tap. */
  let typed = "";

  const show = (key: "incident.logged" | "incident.failed" | null, blocked: boolean) => {
    note.textContent = key ? t(key) : "";
    if (key) note.setAttribute("data-i18n", key);
    else note.removeAttribute("data-i18n");
    // Not `disabled`: the keyboard focus stays on the button.
    btn.setAttribute("aria-disabled", String(blocked));
  };
  const reset = () => {
    turn++;
    show(null, target === null);
  };

  btn.addEventListener("click", async (e) => {
    if (!target || btn.getAttribute("aria-disabled") === "true") return;
    guardDoublePress(e, btn);
    const mine = ++turn;
    show(null, true);
    typed = input.value;
    try {
      await post({ ...payloadTarget(target), mode: "live", ...(typed.trim() ? { note: typed } : {}) });
      // The same words for the same card stay logged once; typing anything makes it a new note.
      if (mine === turn) show("incident.logged", true);
    } catch {
      if (mine === turn) show("incident.failed", false);
    }
  });

  return {
    setEnabled(on) {
      if (on === btn.isConnected) return;
      if (!on) {
        btn.remove();
        note.remove();
        return;
      }
      btn.textContent = t("incident.button");
      btn.setAttribute("aria-label", t("incident.aria"));
      reset();
      row.append(note, btn);
    },
    opened(next) {
      target = next;
      reset();
    },
    edited() {
      if (input.value !== typed) reset();
    },
  };
}
