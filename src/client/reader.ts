// On wide screens the source can follow the current ask alongside the deck.
// Reading, copying, and moving through the source never answer a question.
import type { Card } from "../shared/types";
import { renderOriginal, fitCard, sourceState, type SourceSelection } from "./card-view";
import { $ } from "./dom";
import { resolveAgentDisplayName, setSheetAvatar } from "./avatars";
import { getLocale, t } from "./i18n";
import { reveal } from "./motion";

export function initReader(deps: {
  current(): Card | undefined;
  blocked(): boolean;
  navigate(delta: -1 | 1): void;
  original(card: Card): void;
  selection: SourceSelection;
}) {
  const wide = matchMedia("(min-width: 1200px)");
  const desktop = matchMedia("(min-width: 900px)");
  const reader = $("reader");
  const body = $("readerBody");
  const trigger = $("toggleReader") as HTMLButtonElement;
  const cardEl = $("card");
  let mode = document.documentElement.dataset.design;
  let enabled = mode === "terminal";
  let previous: Card | undefined;
  let state = "";
  let locale = getLocale();

  function sync(card = deps.current()) {
    const nextMode = document.documentElement.dataset.design;
    if (mode !== nextMode && (nextMode === "terminal" || mode === "terminal")) enabled = nextMode === "terminal";
    mode = nextMode;
    const visible = enabled && wide.matches && !!card;
    const selected = card && visible ? sourceState(card, deps.selection.ui(card)) : "";
    const changed = visible === reader.hidden;
    reader.hidden = !visible;
    $("app").classList.toggle("has-reader", visible);
    trigger.disabled = !card;
    trigger.setAttribute("aria-expanded", String(visible));
    trigger.querySelector("span")!.textContent = t(visible ? "detail.sourceHide" : "detail.source");
    const sourceButton = cardEl.querySelector<HTMLElement>('[data-act="original"]');
    if (sourceButton && wide.matches) {
      sourceButton.setAttribute("aria-expanded", String(visible));
      sourceButton.setAttribute("aria-controls", "reader");
    } else if (sourceButton) {
      sourceButton.removeAttribute("aria-expanded");
      sourceButton.removeAttribute("aria-controls");
    }
    if (!visible || !card) {
      if (previous) {
        body.replaceChildren();
        setSheetAvatar($("readerTitle").parentElement, null);
      }
      previous = undefined;
    } else if (card !== previous || state !== selected || locale !== getLocale()) {
      const same = previous?.id === card.id && previous.eventId === card.eventId;
      const scroll = same ? body.scrollTop : 0;
      if (!previous || previous.botName !== card.botName || previous.source !== card.source) {
        setSheetAvatar($("readerTitle").parentElement, card.source === "live" ? card.botName : null);
      }
      $("readerTitle").textContent = t("original.title", { bot: resolveAgentDisplayName(card.botName), n: card.itemNumber });
      const focus = same && body.contains(document.activeElement)
        ? (document.activeElement as HTMLElement).dataset.sourceChoice : undefined;
      renderOriginal(body, card, deps.selection);
      state = selected;
      body.scrollTop = scroll;
      if (focus) body.querySelector<HTMLElement>('[data-source-choice="' + focus + '"]')?.focus({ preventScroll:true });
      if (!same) reveal(body);
      previous = card;
      locale = getLocale();
    }
    if (changed && !cardEl.hidden) fitCard(cardEl);
  }
  function toggle() {
    const card = deps.current();
    if (!card || deps.blocked()) return;
    if (!wide.matches) { deps.original(card); return; }
    enabled = !enabled;
    sync(card);
    if (!enabled && reader.contains(document.activeElement)) cardEl.focus({ preventScroll: true });
  }
  trigger.addEventListener("click", toggle);
  $("readerClose").addEventListener("click", toggle);
  wide.addEventListener("change", () => sync());
  document.addEventListener("keydown", (event) => {
    if (!desktop.matches || event.defaultPrevented || event.isComposing || event.repeat ||
        event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || deps.blocked()) return;
    if ((event.target as HTMLElement)?.closest?.("input,textarea,select,[contenteditable],dialog,#queueItems,[role=slider],[data-compare-surface]")) return;
    const key = event.key.toLowerCase();
    if (key === "j" || key === "k") deps.navigate(key === "j" ? 1 : -1);
    else if (key === "i" || (key === "escape" && !reader.hidden)) toggle();
    else return;
    event.preventDefault();
  });
  return { sync, toggle };
}
