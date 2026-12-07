// 原文 sheet (layer 3): the bot's original text, every option in full, terms and links.

import { bindBackdropDismiss } from "../backdrop";
import type { Card } from "../../shared/types";
import { setSheetAvatar } from "../avatars";
import { renderOriginal } from "../card-view";
import { $ } from "../dom";
import { hideSheet, registerSheet, showSheet } from "./base";
import { t } from "../i18n";

let origBackdrop: HTMLElement | null = null;

export function initOriginalSheet(): HTMLElement {
  origBackdrop = registerSheet($("origBackdrop"));
  $("origClose").addEventListener("click", () => hideSheet(origBackdrop!));
  bindBackdropDismiss(origBackdrop, () => hideSheet(origBackdrop!));
  return origBackdrop;
}

export function openOriginal(card: Card): void {
  if (!origBackdrop) return;
  $("origTitle").textContent = t("original.title", { bot: card.botName, n: card.itemNumber });
  setSheetAvatar(document.querySelector("#origSheet > .dr-head"), card.botName);
  renderOriginal($("origBody"), card);
  $("origBody").scrollTop = 0;
  showSheet(origBackdrop);
}
