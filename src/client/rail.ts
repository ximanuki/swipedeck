// Bot rail beneath the header: ALL + one LED button per bot (needs-you dot, in-progress orbit arc,
// idle / paused), with edge fades while it overflows horizontally. DOM only (createElement / NS).

import { avatarImg } from "./avatars";
import { $ } from "./dom";
import { t } from "./i18n";
import type { DeckState } from "./state";

/** The quiet "working in the background" ring around a bot's avatar (SVG via createElementNS only). */
export function orbitArc(): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "orbit-arc");
  svg.setAttribute("width", "27");
  svg.setAttribute("height", "27");
  svg.setAttribute("viewBox", "0 0 28 28");
  svg.setAttribute("aria-hidden", "true");
  const ring = (stroke: string, width: string) => {
    const c = document.createElementNS(NS, "circle");
    c.setAttribute("cx", "14");
    c.setAttribute("cy", "14");
    c.setAttribute("r", "12");
    c.setAttribute("fill", "none");
    c.setAttribute("stroke", stroke);
    c.setAttribute("stroke-width", width);
    return c;
  };
  const arc = ring("var(--orbit-stroke)", "1.9");
  arc.setAttribute("stroke-linecap", "round");
  arc.setAttribute("stroke-dasharray", "23 53");
  const rot = document.createElementNS(NS, "g");
  rot.setAttribute("class", "orbit-arc-rot");
  rot.appendChild(arc);
  svg.append(ring("var(--orbit-track)", "1.35"), rot);
  return svg;
}

export function updateRailFade(): void {
  const ledbar = $("ledbar");
  const max = ledbar.scrollWidth - ledbar.clientWidth;
  ledbar.classList.toggle("fade-l", ledbar.scrollLeft > 2);
  ledbar.classList.toggle("fade-r", ledbar.scrollLeft + ledbar.clientWidth < ledbar.scrollWidth - 2 && max > 2);
}

export function renderLedBar(state: DeckState, onFilter: (bot: string | null) => void): void {
  const ledbar = $("ledbar");
  const entries = state.botRailEntries();
  const show = state.shouldShowBotRail();
  ledbar.hidden = !show;
  ledbar.replaceChildren();
  if (!show) {
    updateRailFade();
    return;
  }

  const total = state.unsnoozed().length;
  const all = document.createElement("button");
  all.type = "button";
  all.className = "led led-all";
  all.dataset.led = total ? "needs-you" : "idle";
  all.setAttribute("data-testid", "bot-led-all");
  all.setAttribute("aria-pressed", String(state.filterBot === null));
  all.setAttribute("aria-label", t("rail.all", { n: total }));
  const waiting = entries.filter((e) => e.count > 0);
  const faces = (waiting.length ? waiting : entries).slice(0, 3);
  const cluster = document.createElement("span");
  cluster.className = "av-cluster";
  cluster.dataset.n = String(faces.length);
  for (const { bot } of faces) cluster.appendChild(avatarImg(bot.name, "bot-av-stack", true));
  const allName = document.createElement("span");
  allName.className = "name";
  allName.textContent = "ALL";
  all.append(cluster, allName);
  if (total || state.filterBot === null) {
    if (total > 0) {
      const c = document.createElement("span");
      c.className = "cnt";
      c.textContent = String(total);
      all.appendChild(c);
    }
  }
  all.addEventListener("click", () => onFilter(null));
  ledbar.appendChild(all);

  let activeBtn: HTMLButtonElement | null = null;
  for (const { bot, count: n } of entries) {
    const isSelected = state.filterBot === bot.name;
    const led = n > 0 ? "needs-you" : bot.paused ? "paused" : bot.inProgress > 0 ? "in-progress" : "idle";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "led";
    b.classList.toggle("quiet", n === 0);
    b.dataset.led = led;
    b.setAttribute("data-testid", `bot-led-${bot.name}`);
    b.setAttribute("aria-pressed", String(isSelected));
    const ledLabel = t(`rail.status.${led}`);
    b.setAttribute("aria-label", `${bot.name}: ${ledLabel}${n ? ` ${t("rail.count", { n })}` : ""}${t("rail.filterHint")}`);
    const face = document.createElement("span");
    face.className = "led-face";
    const dot = document.createElement("span");
    dot.className = "dot";
    face.append(avatarImg(bot.name, "bot-av-rail"), dot);
    if (led === "in-progress") face.appendChild(orbitArc());
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = bot.name;
    b.append(face, name);
    if (n > 0 || isSelected) {
      const c = document.createElement("span");
      c.className = "cnt";
      c.textContent = String(n);
      b.appendChild(c);
    }
    b.addEventListener("click", () => onFilter(bot.name));
    ledbar.appendChild(b);
    if (isSelected) activeBtn = b;
  }
  if (activeBtn && typeof activeBtn.scrollIntoView === "function") {
    activeBtn.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  updateRailFade();
}
