// Arena banner: the quiet loading line ("info") and dismissible "ok" / "error" notices that float
// above the card, or above whatever sheet / modal dialog is open (styles.css). Text only (textContent).

import { $ } from "./dom";
import { t } from "./i18n";

export type BannerTone = "info" | "ok" | "error";

let msgTimer = 0;

/**
 * Where a visible banner has to live to be seen and tapped; null = its home inside #arena. #arena is
 * below every sheet scrim and inert while one is open (modal-focus.ts), and a modal <dialog> makes
 * everything outside itself inert, so z-index alone is not enough.
 */
function overlayHost(): HTMLElement | null {
  if (typeof document.querySelectorAll !== "function") return null;
  const dialogs = document.querySelectorAll<HTMLElement>("dialog:modal");
  if (dialogs.length) {
    return document.activeElement?.closest<HTMLElement>("dialog:modal") ?? dialogs[dialogs.length - 1]!;
  }
  return document.querySelector("body > :is(.sheet-backdrop, #fs):not([hidden])") ? document.body : null;
}

function place(el: HTMLElement): void {
  const host = el.hidden ? null : overlayHost();
  const parent = host ?? $("arena");
  if (el.parentElement !== parent) parent.appendChild(el);
  el.toggleAttribute("data-over", !!host);
  // Inside a dialog the top layer keeps the banner clear of the dialog's own clipping and transforms.
  if (host?.tagName === "DIALOG" && typeof el.showPopover === "function") {
    el.popover = "manual";
    if (!el.matches(":popover-open")) el.showPopover();
  } else if (el.hasAttribute("popover")) {
    el.removeAttribute("popover");
  }
}

/** Shows (or clears with null) the arena banner. autoClearMs > 0 hides it later. */
export function showMessage(text: string | null, tone: BannerTone = "info", autoClearMs = 0): void {
  const arenaMsg = $("arenaMsg");
  if (msgTimer) {
    clearTimeout(msgTimer);
    msgTimer = 0;
  }
  arenaMsg.hidden = !text;
  place(arenaMsg);
  arenaMsg.textContent = text ?? "";
  arenaMsg.dataset.tone = tone;
  arenaMsg.setAttribute("role", tone === "error" ? "alert" : "status");
  const dismissible = !!text && (tone === "error" || tone === "ok");
  if (dismissible) {
    arenaMsg.tabIndex = 0;
    arenaMsg.setAttribute("aria-label", `${tone === "error" ? t("banner.error") : t("banner.notice")}: ${text}${t("banner.dismissHint")}`);
  } else {
    arenaMsg.removeAttribute("tabindex");
    arenaMsg.setAttribute("aria-label", t("banner.loading"));
  }
  if (text && autoClearMs > 0) {
    msgTimer = window.setTimeout(() => {
      msgTimer = 0;
      showMessage(null);
    }, autoClearMs);
  }
}

export function dismissArenaMsg(): boolean {
  const arenaMsg = $("arenaMsg");
  const tone = arenaMsg.dataset.tone;
  if (arenaMsg.hidden || (tone !== "error" && tone !== "ok")) return false;
  showMessage(null);
  return true;
}

/** Tap / Enter / Space / Esc dismisses an ok / error banner (keys never reach the deck shortcuts). */
export function bindBanner(): void {
  const arenaMsg = $("arenaMsg");
  arenaMsg.addEventListener("click", () => void dismissArenaMsg());
  // A sheet or dialog can open or close while the banner is up: follow it.
  new MutationObserver(() => {
    if (!arenaMsg.hidden || arenaMsg.hasAttribute("data-over")) place(arenaMsg);
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["hidden", "open"] });
  arenaMsg.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " " && e.key !== "Escape") return;
    // Keep the key away from the global deck shortcuts (Space / Enter decide cards).
    e.preventDefault();
    e.stopPropagation();
    dismissArenaMsg();
  });
}
