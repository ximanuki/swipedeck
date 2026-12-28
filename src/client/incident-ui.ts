// Incident report: one small button beside the comment box that logs the card (and whatever is typed, word for word)
// to the owner's incident file. It is not an answer: the card, the draft and the bot are left as they are.
// The three badges next to it say how heavy it is; none has to be chosen.
// While the server has no incident file, neither the button nor the badges exist.

import { INCIDENT_SEVERITIES, type IncidentPayload, type IncidentSeverity } from "../shared/types";
import { guardDoublePress } from "./double-press";
import { applyI18n, t } from "./i18n";
import { icon } from "./icons";
import { payloadTarget, type TargetSnapshot } from "./target";

export interface IncidentUi {
  setEnabled(on: boolean): void;
  /** The comment sheet opened for `target`. */
  opened(target: TargetSnapshot | null): void;
  /** The words in the box may have changed (typed or dictated). */
  edited(): void;
}

/** The mark, then the words in a span of their own: applyI18n replaces everything inside a [data-i18n] element. */
const label = (name: "report" | IncidentSeverity, key: string): (SVGSVGElement | HTMLElement)[] => {
  const words = document.createElement("span");
  words.setAttribute("data-i18n", key);
  return [icon(`incident_${name}`), words];
};

export function initIncidentUi(row: HTMLElement, input: HTMLTextAreaElement, post: (p: IncidentPayload) => Promise<unknown>): IncidentUi {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "voice-btn incident-btn";
  btn.setAttribute("data-testid", "incident-btn");
  btn.append(...label("report", "incident.button"));
  btn.setAttribute("data-i18n-aria", "incident.aria");
  const note = document.createElement("span");
  note.className = "incident-note";
  note.setAttribute("role", "status");
  note.setAttribute("data-testid", "incident-note");

  const badges = document.createElement("div");
  badges.className = "incident-badges";
  badges.setAttribute("role", "group");
  badges.setAttribute("data-testid", "incident-badges");
  badges.setAttribute("data-i18n-aria", "incident.severity");
  for (const severity of INCIDENT_SEVERITIES) {
    const badge = document.createElement("button");
    badge.type = "button";
    badge.className = "voice-btn incident-badge";
    badge.dataset.severity = severity;
    badge.setAttribute("data-testid", `incident-badge-${severity}`);
    badge.append(...label(severity, `incident.${severity}`));
    badge.setAttribute("data-i18n-aria", `incident.${severity}.aria`);
    badge.addEventListener("click", () => {
      pick(picked === severity ? null : severity);
      reset();
    });
    badges.append(badge);
  }
  const band = document.createElement("div");
  band.className = "incident-band";
  band.append(badges, btn);

  let target: TargetSnapshot | null = null;
  let picked: IncidentSeverity | null = null;
  /** Raised with every choice: a slow request clears only the badge it was sent with. */
  let choice = 0;
  /** Raised whenever the sheet or the words change: an older request no longer reports here. */
  let turn = 0;
  /** What was in the box at the last tap. */
  let typed = "";

  const pick = (next: IncidentSeverity | null) => {
    choice++;
    picked = next;
    for (const badge of badges.children) badge.setAttribute("aria-pressed", String((badge as HTMLElement).dataset.severity === next));
  };
  const show = (key: "incident.logged" | `incident.logged.${IncidentSeverity}` | "incident.failed" | null, blocked: boolean) => {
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
    const severity = picked;
    const chosen = choice;
    try {
      await post({ ...payloadTarget(target), mode: "live", ...(typed.trim() ? { note: typed } : {}), ...(severity ? { severity } : {}) });
      if (chosen === choice) pick(null);
      // The same words for the same card stay logged once; typing anything makes it a new note.
      if (mine === turn) show(severity ? `incident.logged.${severity}` : "incident.logged", true);
    } catch {
      if (mine === turn) show("incident.failed", false);
    }
  });

  return {
    setEnabled(on) {
      if (on === btn.isConnected) return;
      if (!on) {
        band.remove();
        note.remove();
        return;
      }
      pick(null);
      reset();
      row.append(note);
      row.after(band);
      applyI18n(band);
    },
    opened(next) {
      target = next;
      pick(null);
      reset();
    },
    edited() {
      if (input.value !== typed) reset();
    },
  };
}
