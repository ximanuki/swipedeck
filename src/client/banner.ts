// Arena banner: the quiet loading line ("info") and dismissible "ok" / "error" notices that float
// above the card, or above whatever sheet / modal dialog is open (styles.css). Text only (textContent),
// plus at most one action button.

import { $ } from "./dom";
import { t } from "./i18n";

export type BannerTone = "info" | "ok" | "error";

/** One button on an ok / error banner (e.g. "tell the agent"); pressing it dismisses the banner first. */
export interface BannerAction {
  label: string;
  run: () => void;
}

let msgTimer = 0;

const OPEN_BRACKETS = "「『（【〔";
const BRACKETS = /([「『（【〔」』）】〕])/;

/** A closing sentence this short ("期限は 12:57 です。") moves to the next row whole, never leaving "です。" alone. */
const LAST_SENTENCE_KEEP = 18;

/**
 * The notice text with each full-width bracket in its own span (`.msg-open` / `.msg-close`), so CSS takes
 * back the half em the bracket carries outside its ink, the same as on the card's "if no reply" line
 * (推奨「月曜の朝」で, not 推奨 「月曜の朝」 で). A bracket right after a Latin letter or a digit (#11「…)
 * keeps a little more of it (`data-after="latin"`), so the two do not touch. A short last sentence is one
 * piece (`.msg-keep`) that never breaks. The text itself is unchanged.
 */
function bracketNodes(text: string): Node[] {
  const sentences = text.match(/[^。]*。|[^。]+$/g) ?? [];
  const last = sentences.length > 1 ? sentences[sentences.length - 1]! : "";
  const keep = last && Array.from(last.trim()).length <= LAST_SENTENCE_KEEP && !BRACKETS.test(last) ? last : "";
  const head = keep ? text.slice(0, text.length - keep.length) : text;
  const nodes = head.split(BRACKETS).filter((part) => part !== "").map((part, i, parts) => {
    if (part.length !== 1 || !BRACKETS.test(part)) return document.createTextNode(part);
    const mark = document.createElement("span");
    mark.className = OPEN_BRACKETS.includes(part) ? "msg-open" : "msg-close";
    mark.textContent = part;
    if (OPEN_BRACKETS.includes(part) && /[A-Za-z0-9]$/.test(parts[i - 1] ?? "")) mark.dataset.after = "latin";
    return mark;
  });
  if (keep) {
    const tail = document.createElement("span");
    tail.className = "msg-keep";
    tail.textContent = keep;
    nodes.push(tail);
  }
  return nodes;
}

/** The modal <dialog> a visible notice has to live in to be seen and heard; null when none is open. */
export function modalDialogHost(): HTMLElement | null {
  let dialogs: ArrayLike<HTMLElement>;
  try {
    dialogs = document.querySelectorAll<HTMLElement>("dialog:modal");
  } catch {
    return null; // a browser too old for :modal: a notice in the wrong place beats none
  }
  if (!dialogs.length) return null;
  return document.activeElement?.closest<HTMLElement>("dialog:modal") ?? dialogs[dialogs.length - 1]!;
}

/**
 * Where a visible banner has to live to be seen and tapped; null = its home inside #arena. #arena is
 * below every sheet scrim and inert while one is open (modal-focus.ts), and a modal <dialog> makes
 * everything outside itself inert, so z-index alone is not enough.
 */
function overlayHost(el: HTMLElement): HTMLElement | null {
  if (typeof document.querySelectorAll !== "function") return null;
  const dialog = modalDialogHost();
  if (dialog) return dialog;
  if (document.querySelector("body > :is(.sheet-backdrop, #fs):not([hidden])")) return document.body;
  // Floating completion receipts must escape #arena's z-index: 1 stacking context so they render
  // strictly above header.top (z-index: 30) across all themes and viewports even with no sheet open.
  return el.hasAttribute("data-receipt") ? document.body : null;
}

function place(el: HTMLElement): void {
  const host = el.hidden ? null : overlayHost(el);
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
export function showMessage(
  text: string | null,
  tone: BannerTone = "info",
  autoClearMs = 0,
  action?: BannerAction,
  opts?: { receipt?: boolean; handoff?: boolean },
): void {
  const arenaMsg = $("arenaMsg");
  if (msgTimer) {
    clearTimeout(msgTimer);
    msgTimer = 0;
  }
  arenaMsg.hidden = !text;
  arenaMsg.toggleAttribute("data-receipt", !!text && opts?.receipt === true);
  arenaMsg.toggleAttribute("data-handoff", !!text && opts?.handoff === true);
  place(arenaMsg);
  // One span for the text: over a sheet the banner is a flex box, which would make each bracket its own item.
  const body = document.createElement("span");
  body.className = "msg-text";
  body.append(...bracketNodes(text ?? ""));
  arenaMsg.replaceChildren(body);
  arenaMsg.dataset.tone = tone;
  arenaMsg.setAttribute("role", tone === "error" ? "alert" : "status");
  const dismissible = !!text && (tone === "error" || tone === "ok");
  if (text && dismissible && action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "arena-msg-action";
    button.dataset.testid = "arena-message-action";
    button.textContent = action.label;
    button.addEventListener("click", (e) => {
      e.stopPropagation();
      showMessage(null);
      action.run();
    });
    arenaMsg.append(" ", button);
  }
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
    if (e.key !== "Escape" && e.target instanceof HTMLElement && e.target.closest("button")) {
      // The action button handles its own Enter / Space; only keep the key away from the deck.
      e.stopPropagation();
      return;
    }
    // Keep the key away from the global deck shortcuts (Space / Enter decide cards).
    e.preventDefault();
    e.stopPropagation();
    dismissArenaMsg();
  });
}
