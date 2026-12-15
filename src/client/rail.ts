// Bot rail beneath the header: ALL + one LED button per bot (needs-you dot, Proposal B orthogonal
// working rings: self solid arc / background worker satellite dots / additive both, idle / paused),
// with edge fades while it overflows horizontally. DOM only (createElement / NS).

import { resolveBotMotion } from "../shared/rail-motion";
import { agentUnreadCount, type ChatUnreadSummary } from "../shared/chat-unread";
import { avatarImg, avatarUrl, resolveAgentDisplayName } from "./avatars";
import { createUnreadBubbleBadge, createUnreadCountBadge } from "./chat-unread";
import { $ } from "./dom";
import { getLocale, t } from "./i18n";
import { bothOrbitSvg, workerOrbitSvg } from "./rail-motion";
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
  svg.setAttribute("data-rail-motion", "self");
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

// Preserve the running SVG animation and focus across ordinary card renders.
// A new filter callback can still take ownership without rebuilding its DOM.
type RailSnapshot = { key: string; filter: (name: string | null) => void; contact?: (agent: string) => void };
const railSnapshots = new WeakMap<HTMLElement, RailSnapshot>();

export function renderLedBar(state: DeckState, onFilter: (bot: string | null) => void, contact?: (agent:string) => void, unread?: ChatUnreadSummary): void {
  const ledbar = $("ledbar");
  const entries = state.botRailEntries();
  const show = state.shouldShowBotRail();
  const snapshot: RailSnapshot = railSnapshots.get(ledbar) ?? { key: "", filter: onFilter };
  snapshot.contact = contact;
  snapshot.filter = onFilter;
  const total = state.unsnoozed().length;
  const key = JSON.stringify([getLocale(), state.filterBot, show, !!contact, total, entries.map(({ bot, count, origin, offline, temporarilyVisible }) => {
    const m = resolveBotMotion(bot);
    return [bot.name, resolveAgentDisplayName(bot.name), bot.paused, bot.inProgress, m.kind, m.workerCount, count, avatarUrl(bot.name), bot.avatarKind, origin, offline, temporarilyVisible, agentUnreadCount(unread, bot.name)];
  })]);
  if (snapshot.key === key) { updateRailFade(); return; }
  snapshot.key = key;
  railSnapshots.set(ledbar, snapshot);
  const oldScroll = ledbar.scrollLeft;
  const focus = ledbar.contains(document.activeElement) ? document.activeElement?.getAttribute("data-testid") : null;
  ledbar.hidden = !show;
  ledbar.replaceChildren();
  if (!show) {
    updateRailFade();
    return;
  }

  const all = document.createElement("button");
  all.type = "button";
  all.className = "led led-all";
  all.dataset.led = total ? "needs-you" : "idle";
  all.setAttribute("data-testid", "bot-led-all");
  all.setAttribute("aria-pressed", String(state.filterBot === null));
  all.setAttribute("aria-label", "ALL · " + t("rail.all", { n: total }));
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
  const totalLabel = document.createElement("span");
  totalLabel.className = "cnt";
  totalLabel.textContent = String(total);
  all.appendChild(totalLabel);
  all.addEventListener("click", () => snapshot.filter(null));
  ledbar.appendChild(all);

  let activeBtn: HTMLButtonElement | null = null;
  for (const entry of entries) {
    const { bot, count: n, origin, offline, temporarilyVisible } = entry;
    const isSelected = state.filterBot === bot.name;
    const motion = resolveBotMotion(bot);
    const working = motion.working;
    const led = n > 0 ? "needs-you" : bot.paused ? "paused" : (working || bot.inProgress > 0) ? "in-progress" : "idle";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "led";
    // A bot can have a pending question in one session and work in another.
    const unreadN = agentUnreadCount(unread, bot.name);
    b.classList.toggle("quiet", n === 0 && !working && unreadN === 0);
    b.dataset.led = led;
    b.dataset.working = String(working);
    b.dataset.motion = motion.kind;
    b.dataset.workers = String(motion.workerCount);
    b.dataset.origin = origin;
    if (offline) b.dataset.offline = "true";
    if (temporarilyVisible) b.dataset.tempVisible = "true";
    if (unreadN > 0) {
      b.dataset.unread = "true";
      b.dataset.unreadCount = String(unreadN);
    }
    b.setAttribute("data-testid", `bot-led-${bot.name}`);
    b.setAttribute("aria-pressed", String(isSelected));
    const statuses: string[] = [];
    if (n) statuses.push(t("rail.status.needs-you") + " " + t("rail.count", { n }));
    if (motion.kind === "both") statuses.push(t("rail.status.both", { n: motion.workerCount }));
    else if (motion.kind === "worker") statuses.push(t("rail.status.worker", { n: motion.workerCount }));
    else if (motion.kind === "self") statuses.push(t("rail.status.self"));
    if (unreadN > 0) statuses.push(t("chat.unreadRail", { n: unreadN }));
    if (bot.paused) statuses.push(t("rail.status.paused"));
    if (offline && n === 0) statuses.push(t("rail.status.offline"));
    if (temporarilyVisible) statuses.push(t("rail.status.tempVisible"));
    const displayName = resolveAgentDisplayName(bot.name);
    const title = displayName + " · " + (statuses.join(" · ") || t("rail.status.idle"));
    b.title = title;
    b.setAttribute("aria-label", title + t(contact ? "chat.hint" : "rail.filterHint"));
    if (contact) {
      b.setAttribute("aria-haspopup", "dialog");
      b.setAttribute("aria-controls", "agentDialog");
      b.title = title + t("chat.hint");
    }
    const face = document.createElement("span");
    face.className = "led-face";
    const dot = document.createElement("span");
    dot.className = "dot";
    face.append(avatarImg(bot.name, "bot-av-rail"), dot);
    if (motion.kind === "self") face.appendChild(orbitArc());
    else if (motion.kind === "worker") face.appendChild(workerOrbitSvg());
    else if (motion.kind === "both") face.appendChild(bothOrbitSvg());
    if (unreadN > 0) face.appendChild(createUnreadBubbleBadge());
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = displayName;
    if (unreadN > 0) b.append(face, createUnreadCountBadge(unreadN), name);
    else b.append(face, name);
    if (n > 0 || isSelected) {
      const c = document.createElement("span");
      c.className = "cnt";
      c.textContent = String(n);
      b.appendChild(c);
    }
    b.addEventListener("click", () => {
      if (snapshot.contact) snapshot.contact(bot.name);
      else snapshot.filter(bot.name);
    });
    ledbar.appendChild(b);
    if (isSelected) activeBtn = b;
  }
  ledbar.scrollLeft = oldScroll;
  if (focus) Array.from(ledbar.querySelectorAll("button")).find(b => b.dataset.testid === focus)?.focus({preventScroll: true});
  if (activeBtn && typeof activeBtn.scrollIntoView === "function") {
    activeBtn.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  updateRailFade();
}
