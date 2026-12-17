// Arena banner: the quiet loading line ("info") and dismissible "ok" / "error" notices that float
// above the card (z-index in styles.css). Text only (textContent), plus at most one action button.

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

/**
 * The notice text with each full-width bracket in its own span (`.msg-open` / `.msg-close`), so CSS takes
 * back the half em the bracket carries outside its ink, the same as on the card's "if no reply" line
 * (推奨「月曜の朝」で, not 推奨 「月曜の朝」 で). The text itself is unchanged.
 */
function bracketNodes(text: string): Node[] {
  return text.split(BRACKETS).filter((part) => part !== "").map((part) => {
    if (part.length !== 1 || !BRACKETS.test(part)) return document.createTextNode(part);
    const mark = document.createElement("span");
    mark.className = OPEN_BRACKETS.includes(part) ? "msg-open" : "msg-close";
    mark.textContent = part;
    return mark;
  });
}

/** Shows (or clears with null) the arena banner. autoClearMs > 0 hides it later. */
export function showMessage(text: string | null, tone: BannerTone = "info", autoClearMs = 0, action?: BannerAction): void {
  const arenaMsg = $("arenaMsg");
  if (msgTimer) {
    clearTimeout(msgTimer);
    msgTimer = 0;
  }
  arenaMsg.hidden = !text;
  arenaMsg.replaceChildren(...bracketNodes(text ?? ""));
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
