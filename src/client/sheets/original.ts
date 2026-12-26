// 原文 sheet (layer 3): the bot's original text, every option in full, terms and links.

import { bindBackdropDismiss } from "../backdrop";
import type { Card } from "../../shared/types";
import { resolveAgentDisplayName, setSheetAvatar } from "../avatars";
import { renderOriginal, type SourceSelection } from "../card-view";
import { $ } from "../dom";
import { disconnectHorizontalEdgeFades } from "../scroll-edge-fade";
import { hideSheet, onSheetHidden, registerSheet, showSheet } from "./base";
import { t } from "../i18n";
import { snapshotOf, type TargetSnapshot } from "../target";

let origBackdrop: HTMLElement | null = null;
/** The card + ask the open sheet shows; a live refresh closes it when that ask is gone or replaced. */
let origSnap: TargetSnapshot | null = null;
let selection: SourceSelection | undefined;

function releaseOriginalBody(): void {
  const body = document.getElementById("origBody");
  if (!body) return;
  disconnectHorizontalEdgeFades(body);
  if (body.childNodes.length > 0) body.replaceChildren();
}

export function initOriginalSheet(actions?: SourceSelection): HTMLElement {
  selection = actions;
  origBackdrop = registerSheet($("origBackdrop"), "modal", closeOriginal);
  onSheetHidden(() => {
    if (origBackdrop?.hidden) {
      releaseOriginalBody();
      origSnap = null;
    }
  });
  $("origClose").addEventListener("click", closeOriginal);
  bindBackdropDismiss(origBackdrop, closeOriginal);
  return origBackdrop;
}

export function openOriginal(card: Card): void {
  if (!origBackdrop) return;
  const sheet = $("origSheet");
  sheet.style.transform = "";
  sheet.style.transition = "";
  sheet.style.removeProperty("translate");
  $("origTitle").textContent = t("original.title", { bot: resolveAgentDisplayName(card.botName), n: card.itemNumber });
  setSheetAvatar(document.querySelector("#origSheet > .dr-head"), card.botName);
  renderOriginal($("origBody"), card, selection);
  $("origBody").scrollTop = 0;
  origSnap = snapshotOf(card);
  showSheet(origBackdrop);
}

/** The snapshotted target of the open 原文 sheet, or null when it is closed. */
export function originalTarget(): TargetSnapshot | null {
  return origBackdrop && !origBackdrop.hidden ? origSnap : null;
}

export function closeOriginal(): void {
  if (origBackdrop && !origBackdrop.hidden) hideSheet(origBackdrop);
  else releaseOriginalBody();
  origSnap = null;
}
