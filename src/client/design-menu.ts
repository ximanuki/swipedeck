import { showDialog } from "./overlay-stack";
import { bindBackdropDismiss, markBackdropOpened } from "./backdrop";
import { $ } from "./dom";
import { playSheet } from "./choreography";
import { icon } from "./icons";
import { materialSwatch } from "./material-swatch";

import { designs, SURFACE_KEY } from "./surfaces";

/** Change the current surface in place. A reload would drop the current
 * selection, a pending reply or memo. No network request is necessary. */
export function bindDesignMenu(onChange: () => void): void {
  const dlg = $("designMenu") as HTMLDialogElement;
  const panel = $("designChoices");
  const root = document.documentElement;
  const key = SURFACE_KEY;
  let last = root.dataset.design;
  window.addEventListener("swipedeck:prefs", () => {
    if (last === root.dataset.design) return;
    last = root.dataset.design;
    const url = new URL(location.href);
    // A review link is temporary. An explicit choice takes precedence
    // over its old scheme when the user refreshes the page.
    const look = ["design", "variant", "scheme", "mode", "style", "skin", "canvas", "card", "text", "accent", "guard", "border", "opt", "optsel", "dock"];
    if (url.searchParams.has("theme") || look.some((key) => url.searchParams.has(key))) {
      for (const key of look) url.searchParams.delete(key);
      if (last) url.searchParams.set("theme", last);
      else url.searchParams.delete("theme");
      history.replaceState(history.state, "", url);
    }
    onChange();
  });
  const open = () => {
    panel.replaceChildren();
    const active = root.dataset.design ?? "standard";
    for (const { id, name, mode } of designs) {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.designChoice = id;
      b.setAttribute("aria-pressed", String(active === id));
      const title = document.createElement("strong");
      title.textContent = name;
      const mark = document.createElement("span");
      mark.className = "design-swatch";
      mark.append(materialSwatch(id));
      b.append(mark);
      b.append(title);
      if (active === id) {
        const markActive = document.createElement("span");
        markActive.className = "theme-check";
        markActive.append(icon("check"));
        mark.append(markActive);
      }
      b.addEventListener("click", () => {
        dlg.close();
        if (!$("settingsBackdrop").hidden) $("settingsClose").click();
        if (id === "standard") delete root.dataset.design;
        else root.dataset.design = id;
        try {
          if (id === "standard") localStorage.removeItem(key);
          else localStorage.setItem(key, id);
        } catch { /* still applies for this session */ }
        const prefs = window.swipedeckPrefs;
        prefs?.set(id === "standard" ? prefs.standard() : { scheme: "ink", mode });
      });
      panel.appendChild(b);
    }
    showDialog(dlg);
    playSheet(dlg);
    markBackdropOpened(dlg);
    panel.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: false });
  };
  $("showDesign").addEventListener("click", open);
  $("settingsThemes").addEventListener("click", open);
  bindBackdropDismiss(dlg, () => dlg.close());
}
