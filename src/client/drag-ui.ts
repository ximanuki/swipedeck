// Drag feedback for the compact card and the fullscreen stage: direction glows, edge pills,
// decision spotlight, wall bump, snap-back and fly-out. DOM only.

import type { Card, ChoiceMap, ChoiceOption, Direction } from "../shared/types";
import { needsHold } from "../shared/answer";
import { DIRECTIONS } from "../shared/types";
import { flyProfile, springBack } from "./choreography";
import { motion, reduced, transitionFor } from "./motion";
import type { CardHandoff } from "./handoff";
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
  handoff: CardHandoff;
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
  private sample?: { x:number; y:number; t:number; vx:number; vy:number };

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
    delete this.cardEl.dataset.swipeTarget;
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
    const confirm = last && needsHold(c);
    const cue = view.returning ? t("detail.cancelled") : !view.locked ? t("drag.more")
      : !last ? t("drag.releaseNext") : confirm ? t("detail.hold") : t("drag.releaseDecide");
    $("spState").textContent = cue;
    $("spReset").hidden = !!view.returning;
    spotlight.dataset.returning = String(!!view.returning);
    $("spLabel").textContent = c.label;
    const detail = c.plain?.why ?? c.plain?.change ?? c.plain?.effect ?? c.detail;
    $("spDetail").textContent = detail ?? "";
    $("spDetail").hidden = !detail;
    ($("spMeter") as HTMLElement).style.transform = `scaleX(${view.progress})`;
    spotlight.setAttribute("aria-label", [dirName(dir), c.label, cue].join(" "));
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
    const time = performance.now();
    const prior = this.sample;
    const dt = prior ? time - prior.t : 0;
    const sample = { x:view.x, y:view.y, t:time, vx:0, vy:0 };
    if (prior && dt > 0 && dt < 100) {
      sample.vx=.28*prior.vx + .72*(view.x-prior.x)/Math.max(dt,4);
      sample.vy=.28*prior.vy + .72*(view.y-prior.y)/Math.max(dt,4);
    }
    this.sample=sample;
    const cardEl = this.cardEl;
    this.arena.classList.add("dragging");
    cardEl.classList.remove("enter");
    if (inFs) this.d.fs.setStage(view.x, view.y, view.wall ? 0 : view.x * 0.02, false);
    else {
      cardEl.style.transition = "none";
      cardEl.style.transform = `translate(${view.x}px, ${view.y}px) rotate(${view.wall || reduced() ? 0 : view.x * 0.028}deg)`;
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
    if (c && !view.wall && !view.returning && !inFs) cardEl.dataset.swipeTarget = view.dir;
    else delete cardEl.dataset.swipeTarget;
    if (c && !view.wall) this.showSpotlight(view.dir, c, view, card);
    else this.spotlight.hidden = true;
    if (!view.wall && !this.wallBump.hidden) this.hideWallBumpSoon();
    if (ev.lockChanged) {
      this.d.fx.lockTick();
      if (!reduced() && this.spotlight.animate) {
        const delta = view.locked ? 1.031 : .986;
        this.spotlight.animate([{scale:String(delta)},{scale:"1"}],
          {duration:195,easing:"cubic-bezier(.18,1.32,.43,1)"});
      }
    }
    if (ev.bump) {
      this.d.fx.wallThud();
      this.showWallBump(view.dir, inFs);
    }
  }

  snapBack(inFs: boolean, wall: boolean): void {
    this.sample = undefined;
    const cardEl = this.cardEl;
    this.clear();
    this.hideWallBumpSoon();
    if (inFs) this.d.fs.setStage(0, 0, 0, true);
    else {
      cardEl.style.transition = springBack(wall);
      cardEl.style.transform = "";
    }
    delete cardEl.dataset.dragX;
    delete cardEl.dataset.dragY;
  }

  pinExit(el: HTMLElement): void {
    // offsetHeight excludes the drag rotation and translation.
    const height = el.offsetHeight;
    el.classList.remove("enter");
    el.style.height = height + "px";
    el.style.flex = "none";
    el.dataset.exiting = "true";
  }

  flyOut(el: HTMLElement, dir: Direction, inFs: boolean, done: () => void, prepare?: () => void): void {
    const x = dir === "left" ? -1 : dir === "right" ? 1 : 0;
    const y = dir === "up" ? -1 : dir === "down" ? 1 : 0;
    let settled = false;
    let safetyTimer = 0;
    let animation: Animation | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(safetyTimer);
      animation?.cancel();
      if (!inFs) {
        el.style.removeProperty("height");
        el.style.removeProperty("flex");
        delete el.dataset.exiting;
      }
      done();
    };
    if (reduced() || document.hidden) {
      queueMicrotask(finish);
      return;
    }
    if (inFs) {
      this.d.fs.setStage(x * window.innerWidth * 1.15, y * window.innerHeight * 1.15, x * 9, true);
      window.setTimeout(finish, motion.exit);
      return;
    }
    // An exit starts at the finger, not at the origin. Travel just beyond the
    // clipped arena, maintaining the cross-axis offset instead of snapping up.
    const dx = Number(el.dataset.dragX ?? 0);
    const dy = Number(el.dataset.dragY ?? 0);
    const farX = Math.max(Math.abs(dx) + 32, this.arena.clientWidth + el.offsetHeight * 0.10);
    const farY = Math.max(Math.abs(dy) + 32, this.arena.clientHeight + el.offsetWidth * 0.10);
    const speed = this.sample && performance.now() - this.sample.t < 80
      ? this.sample.vx*x + this.sample.vy*y : 0;
    this.sample = undefined;
    const profile = flyProfile(speed, x ? farX - Math.abs(dx) : farY - Math.abs(dy));
    const target = "translate(" + (x ? x * farX : dx) + "px, " + (y ? y * farY : dy) + "px) rotate(" + (x * profile.rotation) + "deg) scale(" + profile.scale + ")";
    if (typeof el.animate !== "function") {
      el.style.transition = transitionFor("exit");
      el.style.transform = target;
      window.setTimeout(finish, motion.exit);
      return;
    }
    const duration = profile.duration;
    // Sample velocity before the incoming card incurs any typesetting work.
    prepare?.();
    this.d.handoff.play(dir, duration, profile.ease, dx, dy);
    animation = el.animate([
      { transform: el.style.transform || "translate(0px, 0px) rotate(0deg)" },
      { transform: target },
    ], { duration, easing: profile.ease, fill: "forwards" });
    // Navigation/OS cancellation and background throttling must not leave
    // the queue locked. Every completion path hands off exactly once.
    void animation.finished.then(finish, finish);
    safetyTimer = window.setTimeout(finish, duration + 120);
  }
}
