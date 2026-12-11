// Drag feedback for the compact card and the fullscreen stage: direction glows, edge pills,
// decision spotlight, wall bump, snap-back and fly-out. DOM only.

import type { Card, ChoiceMap, ChoiceOption, Direction } from "../shared/types";
import { needsHold } from "../shared/answer";
import { DIRECTIONS } from "../shared/types";
import { isSequence } from "./card-view";
import { $ } from "./dom";
import { t } from "./i18n";
import type { FullscreenController } from "./fullscreen";
import { DIR_COLOR, type Fx } from "./fx";
import type { DragView, GestureEvent } from "./gestures";

export const ARROW: Record<Direction, string> = { right: "→", left: "←", up: "↑", down: "↓" };
export const DIR_JA: Record<Direction, string> = { right: "右", left: "左", up: "上", down: "下" };
const dirName = (dir: Direction) => t(`drag.${dir}`);

export interface DragUiDeps {
  fs: FullscreenController;
  fx: Fx;
  choicesOf: (card: Card | undefined) => ChoiceMap | null;
  stepOf: (card: Card) => number;
  /** Checked count of the step in view in multi-select mode; null (or absent) when single select. */
  multiCountOf?: (card: Card | undefined) => number | null;
}

export class DragUi {
  private readonly arena = $("arena");
  private readonly cardEl = $("card");
  private readonly spotlight = $("spotlight");
  private readonly wallBump = $("wallBump");
  readonly pills: Record<Direction, HTMLElement> = { up: $("dtUp"), down: $("dtDown"), left: $("dtLeft"), right: $("dtRight") };
  private readonly glows: Record<Direction, HTMLElement> = { up: $("gUp"), down: $("gDown"), left: $("gLeft"), right: $("gRight") };
  private bumpTimer = 0;

  constructor(private d: DragUiDeps) {}

  /** Edge pills under the card: the option label per direction, or a wall. */
  renderPills(card: Card | undefined): void {
    for (const dir of DIRECTIONS) {
      const p = this.pills[dir];
      const c = this.d.choicesOf(card)?.[dir] ?? null;
      const multi = this.d.multiCountOf?.(card) ?? null;
      p.classList.toggle("wall", !c);
      p.classList.toggle("multi", multi !== null);
      p.classList.toggle("rec", !!c?.recommended);
      p.classList.remove("lit");
      const ar = document.createElement("span");
      ar.className = "ar";
      ar.textContent = ARROW[dir];
      const tx = document.createElement("span");
      tx.className = "tx";
      // Multi mode: right reads `✓ 2件で決定` (or `項目を選択` while nothing is checked); others are walls.
      const multiText = multi !== null && dir === "right" ? (multi > 0 ? t("drag.multiCommit", { n: multi }) : t("drag.multiSelect")) : null;
      tx.textContent = multiText ?? (c ? c.label : "—");
      p.replaceChildren(ar, tx);
      p.setAttribute(
        "aria-label",
        multiText ? `${dirName(dir)} swipe: ${multiText}` : c ? `${dirName(dir)} swipe: ${c.label}${c.recommended ? ` (${t("card.recommended")})` : ""}` : `${dirName(dir)}: ${t("drag.noChoice")}`,
      );
      p.hidden = !card;
    }
  }

  clear(): void {
    this.arena.classList.remove("dragging");
    for (const d of DIRECTIONS) {
      this.glows[d].style.opacity = "0";
      this.glows[d].classList.remove("wall");
      this.pills[d].classList.remove("lit");
    }
    this.spotlight.hidden = true;
  }

  private showSpotlight(dir: Direction, c: ChoiceOption, view: DragView, card: Card): void {
    const step = this.d.stepOf(card);
    const seq = isSequence(card) ? `${t("drag.sequence", { step: step + 1, n: card.questions.length })} · ` : "";
    const hold = needsHold(c) ? ` · ${t("drag.hold")}` : "";
    const spotlight = this.spotlight;
    spotlight.hidden = false;
    spotlight.style.setProperty("--sp", DIR_COLOR[dir]);
    spotlight.classList.toggle("bottom", dir === "up");
    spotlight.classList.toggle("locked", view.locked);
    $("spArrow").textContent = ARROW[dir];
    const multi = this.d.multiCountOf?.(card) ?? null;
    $("spKind").textContent =
      seq + (multi !== null ? t("drag.multiCommit", { n: multi }) : c.kind === "reply" ? (c.recommended ? t("card.recommended") : t("drag.option", { n: (c.replyIndex ?? 0) + 1 })) : t("drag.fixed")) + hold;
    const last = !isSequence(card) || step >= card.questions.length - 1;
    $("spState").textContent = view.locked ? (last ? t("drag.releaseDecide") : t("drag.releaseNext")) : t("drag.more");
    $("spLabel").textContent = c.label;
    $("spDetail").textContent = c.detail ?? "";
    $("spDetail").hidden = !c.detail;
    ($("spMeter") as HTMLElement).style.transform = `scaleX(${view.progress})`;
    spotlight.setAttribute("aria-label", `${dirName(dir)}: ${c.label}${view.locked ? t("drag.releaseAria") : ""}`);
    spotlight.dataset.dir = dir;
    spotlight.dataset.cardId = card.id;
  }

  private showWallBump(dir: Direction, inFs: boolean): void {
    const wallBump = this.wallBump;
    const r = inFs ? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight } : this.arena.getBoundingClientRect();
    wallBump.hidden = false;
    wallBump.dataset.dir = dir;
    wallBump.style.left = "";
    wallBump.style.top = "";
    wallBump.style.transform = "";
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const pos: Record<Direction, [number, number]> = {
      up: [cx, r.top + 27],
      down: [cx, r.top + r.height - 27],
      left: [r.left + 16, cy],
      right: [r.left + r.width - 16, cy],
    };
    wallBump.classList.toggle("vert", dir === "left" || dir === "right");
    const [x, y] = pos[dir];
    wallBump.style.left = `${x}px`;
    wallBump.style.top = `${y}px`;
    wallBump.style.transform = "translate(-50%, -50%)";
    wallBump.setAttribute("aria-label", `${dirName(dir)}: ${t("drag.noChoice")}`);
    window.clearTimeout(this.bumpTimer);
  }

  hideWallBumpSoon(): void {
    window.clearTimeout(this.bumpTimer);
    this.bumpTimer = window.setTimeout(() => (this.wallBump.hidden = true), 450);
  }

  apply(ev: Extract<GestureEvent, { kind: "drag" }>, card: Card, inFs: boolean): void {
    const { view } = ev;
    const cardEl = this.cardEl;
    this.arena.classList.add("dragging");
    if (inFs) this.d.fs.setStage(view.x, view.y, view.wall ? 0 : view.x * 0.02, false);
    else {
      cardEl.style.transition = "none";
      cardEl.style.transform = `translate(${view.x}px, ${view.y}px) rotate(${view.wall ? 0 : view.x * 0.05}deg)`;
    }
    cardEl.dataset.dragX = view.x.toFixed(1);
    cardEl.dataset.dragY = view.y.toFixed(1);
    for (const d of DIRECTIONS) {
      const on = d === view.dir;
      this.glows[d].classList.toggle("wall", on && view.wall);
      this.glows[d].style.opacity = on ? (view.wall ? "0.8" : String(Math.min(1, view.progress * 1.1))) : "0";
      this.pills[d].classList.toggle("lit", on && view.locked);
    }
    const c = this.d.choicesOf(card)?.[view.dir] ?? null;
    if (c && !view.wall) this.showSpotlight(view.dir, c, view, card);
    else this.spotlight.hidden = true;
    if (!view.wall && !this.wallBump.hidden) this.hideWallBumpSoon();
    if (ev.lockChanged) this.d.fx.lockTick();
    if (ev.bump) {
      this.d.fx.wallThud();
      this.showWallBump(view.dir, inFs);
    }
  }

  snapBack(inFs: boolean, wall: boolean): void {
    const cardEl = this.cardEl;
    this.clear();
    this.hideWallBumpSoon();
    if (inFs) this.d.fs.setStage(0, 0, 0, true);
    else {
      cardEl.style.transition = wall ? "transform .36s cubic-bezier(.3,1.7,.45,1)" : "transform .22s cubic-bezier(.2,.8,.2,1)";
      cardEl.style.transform = "";
    }
    delete cardEl.dataset.dragX;
    delete cardEl.dataset.dragY;
  }

  flyOut(el: HTMLElement, dir: Direction, inFs: boolean, done: () => void): void {
    const fxX = dir === "left" ? -1 : dir === "right" ? 1 : 0;
    const fxY = dir === "up" ? -1 : dir === "down" ? 1 : 0;
    const dist = Math.max(window.innerWidth, window.innerHeight) * 1.1;
    if (inFs) this.d.fs.setStage(fxX * dist, fxY * dist, fxX * 14, true);
    else {
      el.style.transition = "transform .24s cubic-bezier(.4,0,.8,.4), opacity .24s";
      el.style.transform = `translate(${fxX * dist}px, ${fxY * dist}px) rotate(${fxX * 22}deg)`;
    }
    window.setTimeout(done, 240);
  }
}
