import type { Card, Direction } from "../shared/types";
import { fitCard, renderCardContent, type CardPosition, type CardUi } from "./card-view";
import { reduced } from "./motion";

type Attr = [Element, string, string];
interface Prepared {
  card: Card;
  position: CardPosition;
  step: number;
  view: string;
  names: Attr[];
}

function viewKey() {
  return [innerWidth, innerHeight, document.documentElement.lang, document.documentElement.dataset.design].join("/");
}

/**
 * Stage the actual incoming nodes while the previous card is still flying.
 * The passive plane is inert, has no ids shared with the live card and is
 * revealed only on the side the departing card has already vacated. At rest
 * these same nodes move into the long-lived gesture / keyboard target.
 */
export class CardHandoff {
  private next: Prepared | null = null;
  private reveal?: Animation;
  constructor(private layer: HTMLElement) {
    layer.inert = true;
  }

  prepare(live: HTMLElement, card: Card, ui: CardUi, position: CardPosition) {
    if (reduced() || document.hidden || typeof live.animate !== "function") return;
    this.clear();
    const face = document.createElement("div");
    face.className = "card";
    face.dataset.mode = card.mode;
    renderCardContent(face, card, ui, position);
    const names: Attr[] = [];
    for (const node of face.querySelectorAll("[id],[data-testid]")) {
      for (const name of ["id", "data-testid"]) {
        const value = node.getAttribute(name);
        if (value !== null) {
          names.push([node, name, value]);
          node.removeAttribute(name);
        }
      }
    }
    const arena = live.parentElement!;
    const top = live.offsetTop;
    const bottom = parseFloat(getComputedStyle(arena).paddingBottom) || 0;
    const layer = this.layer;
    layer.style.top = top + "px";
    layer.style.left = live.offsetLeft + "px";
    layer.style.width = live.offsetWidth + "px";
    layer.style.height = Math.max(1, arena.clientHeight - top - bottom) + "px";
    layer.className = "card-under " + face.className;
    Object.assign(layer.dataset, face.dataset);
    layer.replaceChildren(...face.childNodes);
    layer.hidden = false;
    fitCard(layer);
    this.next = { card, position, step: ui.step, names, view: viewKey() };
  }

  /** The two planes share the exit's compositor clock and easing. */
  play(direction: Direction, duration: number, easing: string, dx: number, dy: number) {
    if (!this.next) return;
    const layer = this.layer;
    const horizontal = direction === "left" || direction === "right";
    const extent = horizontal ? layer.offsetWidth : layer.offsetHeight;
    const travel = direction === "left" ? -dx : direction === "up" ? -dy : horizontal ? dx : dy;
    // On a fast swipe most of the card may already be outside the arena.
    // Begin with the area the finger has uncovered, including the first paint
    // before WebView's compositor starts the pair of animations.
    const uncovered = Math.min(1, Math.max(0, travel / Math.max(1, extent) - .065));
    const edge = ((1 - uncovered) * 100).toFixed(2) + "%";
    const mask = { left: "0 0 0 " + edge, right: "0 " + edge + " 0 0", up: edge + " 0 0 0", down: "0 0 " + edge + " 0" };
    layer.style.clipPath = "inset(" + mask[direction] + ")";
    layer.style.opacity = String(.28 + .4 * uncovered);
    this.reveal = layer.animate([
      { clipPath: layer.style.clipPath, transform: "scale(.976)", opacity: Number(layer.style.opacity) },
      { clipPath: "inset(0 0 0 0)", transform: "scale(.996)", opacity: .7, offset: .94 },
      { clipPath: "inset(0 0 0 0)", transform: "scale(.997)", opacity: .72 },
    ], { duration, easing, fill: "both" });
  }

  /** Never promote a stale ask, a different selection or an old orientation. */
  take(live: HTMLElement, card: Card, ui: CardUi, position: CardPosition): boolean {
    const cached = this.next;
    if (!cached) return false;
    const valid = cached.card === card && cached.step === ui.step && cached.view === viewKey() &&
      cached.position.index === position.index && cached.position.total === position.total;
    if (valid) {
      const layer = this.layer;
      for (const [node, name, value] of cached.names) node.setAttribute(name, value);
      for (const cls of ["text", "risk-hard", "risk-soft", "has-portrait", "focused"]) {
        live.classList.toggle(cls, layer.classList.contains(cls));
      }
      live.dataset.kind = layer.dataset.kind!;
      live.append(...layer.childNodes);
    }
    this.clear();
    return valid;
  }

  clear() {
    this.reveal?.cancel();
    this.reveal = undefined;
    this.next = null;
    this.layer.hidden = true;
    this.layer.replaceChildren();
    this.layer.className = "card-under";
    this.layer.removeAttribute("style");
  }
}
