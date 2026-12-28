// Bot rail beneath the header: ALL + one LED button per bot (needs-you dot, Proposal B orthogonal
// working rings: self solid arc / background worker satellite dots / additive both, idle / paused),
// with edge fades while it overflows horizontally. DOM only (createElement / NS).
// Without a saved order, bots are ordered newest message first (see shared/rail-recent). The order never moves under a
// finger: it waits while the rail is touched, scrolled or a mouse moves over it, then slides into
// place, and a tap that starts just after a move opens the bot that was drawn there before it.

import { resolveBotMotion } from "../shared/rail-motion";
import { normalizeAgentKey } from "../shared/rail-prefs";
import { agentUnreadCount, type ChatUnreadSummary } from "../shared/chat-unread";
import { avatarImg, avatarUrl, resolveAgentDisplayName } from "./avatars";
import { createUnreadBubbleBadge } from "./chat-unread";
import { $ } from "./dom";
import { vibrateIfActive } from "./fx";
import { getLocale, t } from "./i18n";
import {
  keepShownOrder,
  orderByNewestMessage,
  orderPinnedFirst,
  RAIL_LATE_TAP_MS,
  RAIL_MOVE_MS,
  RAIL_SEEN_MS,
  RAIL_SETTLE_MS,
  sameOrder,
} from "../shared/rail-recent";
import { reduced } from "./motion";
import { formatAgentLiveness } from "./liveness";
import { installRailLongPress, pinGlyph, railPinMenuOpen } from "./rail-pins";
import { bothOrbitSvg, workerOrbitSvg } from "./rail-motion";
import type { RailPrefsUiController } from "./rail-prefs-ui";
import type { DeckState } from "./state";

/** Shared by the rail button's tooltip and accessible name. */
export function railWorkerStatus(kind: "worker" | "both", n: number): string {
  if (kind === "both") return t(n === 1 ? "rail.status.bothOne" : "rail.status.both", { n });
  return t(n === 1 ? "rail.status.workerOne" : "rail.status.worker", { n });
}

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

/** A pointer that never reports its release stops holding the rail after this long. */
const RAIL_HOLD_MAX_MS = 8000;

type ShownRect = { target: string | null; left: number; right: number; top: number; bottom: number };

/** What the rail is doing with the owner's pointer (one per #ledbar). */
interface RailGuard {
  /** A finger or button is down on the rail: nothing is rebuilt, or the tap would be lost. */
  heldSince: number;
  /** The order stays as drawn until then (performance.now()). */
  quietUntil: number;
  timer: ReturnType<typeof setTimeout> | null;
  /**
   * The layout the owner last had time to see, where it sat on screen, and when it stopped being
   * drawn. A late tap is read against these screen places as they were: a scroll the rail made by
   * itself afterwards (to keep a filtered bot in view) never shifts them. A scroll the owner makes
   * drops the record, since they then aim at what they see.
   */
  moved: { at: number; rects: ShownRect[] } | null;
  /** Where a late tap was aimed: a bot name, or null for ALL. */
  intent: { target: string | null; at: number } | null;
  /** Clears an aim whose press ended without a click (dragged off the bot). */
  intentTimer: ReturnType<typeof setTimeout> | null;
}

// Preserve the running SVG animation and focus across ordinary card renders.
// A new filter callback can still take ownership without rebuilding its DOM.
type RailSnapshot = {
  key: string;
  filter: (name: string | null) => void;
  contact?: (agent: string) => void;
  actions?: Pick<RailPrefsUiController, "togglePin" | "reorder">;
  state?: DeckState;
  unread?: ChatUnreadSummary;
  /** Bot names in the order last drawn, and since when (performance.now()). */
  order: string[];
  /** Normalized keys of bots rendered inside the pin shelf on the last draw. */
  pinnedKeys: Set<string>;
  orderSince: number;
  /** A render was held back and has to run once the rail is quiet. */
  pending: boolean;
  guard: RailGuard;
};
const railSnapshots = new WeakMap<HTMLElement, RailSnapshot>();

const now = () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());

function guardBusy(guard: RailGuard, at = now()): boolean {
  if (guard.heldSince > 0 && at - guard.heldSince > RAIL_HOLD_MAX_MS) guard.heldSince = 0;
  return railPinMenuOpen() || guard.heldSince > 0 || at < guard.quietUntil;
}

function flushLater(ledbar: HTMLElement, snapshot: RailSnapshot): void {
  const guard = snapshot.guard;
  if (guard.timer) clearTimeout(guard.timer);
  guard.timer = null;
  if (!snapshot.pending || guard.heldSince > 0 || railPinMenuOpen()) return;
  guard.timer = setTimeout(() => {
    guard.timer = null;
    if (!snapshot.pending || !snapshot.state) return;
    if (guardBusy(guard)) { flushLater(ledbar, snapshot); return; }
    renderLedBar(snapshot.state, snapshot.filter, snapshot.contact, snapshot.unread, snapshot.actions);
  }, Math.max(0, guard.quietUntil - now()) + 16);
}

function shownRects(ledbar: HTMLElement): ShownRect[] {
  const out: ShownRect[] = [];
  for (const el of Array.from(ledbar.querySelectorAll<HTMLElement>("button.led"))) {
    const r = el.getBoundingClientRect();
    out.push({ target: el.dataset.bot ?? null, left: r.left, right: r.right, top: r.top, bottom: r.bottom });
  }
  return out;
}

function installGuard(ledbar: HTMLElement, snapshot: RailSnapshot): void {
  if (ledbar.dataset.railGuard === "on") return;
  ledbar.dataset.railGuard = "on";
  const guard = snapshot.guard;
  const settle = () => {
    guard.quietUntil = now() + RAIL_SETTLE_MS;
    flushLater(ledbar, snapshot);
  };
  const release = () => {
    if (!guard.heldSince) return;
    guard.heldSince = 0;
    settle();
  };
  const dropIntent = () => {
    guard.intent = null;
    if (guard.intentTimer) clearTimeout(guard.intentTimer);
    guard.intentTimer = null;
  };
  ledbar.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const at = now();
    guard.heldSince = at;
    dropIntent();
    const moved = guard.moved;
    if (!moved || at - moved.at > RAIL_LATE_TAP_MS) return;
    // A bot the owner reached by keyboard or a screen reader (its focus ring shows) is pressed on
    // purpose, wherever it now sits.
    const pressed = e.target instanceof Element ? e.target.closest("button.led") : null;
    if (pressed && pressed === document.activeElement && pressed.matches(":focus-visible")) return;
    // The owner aimed at what was drawn before the move: read the tap against those screen places.
    const hit = moved.rects.find((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom);
    if (hit) guard.intent = { target: hit.target, at };
  }, { capture: true, passive: true });
  // Space presses a button on release: hold the rail between the two, as for a finger.
  let spaceDown = false;
  ledbar.addEventListener("keydown", (e) => {
    if (e.key !== " " && e.key !== "Spacebar") return;
    spaceDown = true;
    guard.heldSince = guard.heldSince || now();
  });
  const releaseSpace = () => {
    if (!spaceDown) return;
    spaceDown = false;
    release();
  };
  ledbar.addEventListener("keyup", (e) => {
    if (e.key !== " " && e.key !== "Spacebar") return;
    // The button's own click runs on this keyup; draw after it.
    setTimeout(releaseSpace, 0);
  });
  // Focus leaving the rail ends only a Space press. A mouse press in Safari focuses nothing and
  // drops the old focus, so it must not count as the press ending; its pointerup does that.
  ledbar.addEventListener("focusout", (e) => {
    if (!ledbar.contains(e.relatedTarget as Node | null)) releaseSpace();
  });
  // The owner scrolling the rail now aims at what they see.
  ledbar.addEventListener("wheel", () => { guard.moved = null; }, { passive: true });
  // A mouse moving over the rail is on its way to a bot. A parked one does not hold the order for
  // ever: the waiting timer checks again before it draws.
  ledbar.addEventListener("pointermove", (e) => {
    if (e.pointerType === "mouse") guard.quietUntil = now() + RAIL_SETTLE_MS;
  }, { passive: true });
  ledbar.addEventListener("scroll", settle, { passive: true });
  // The release can land outside the rail; listen where it always arrives.
  window.addEventListener("pointerup", () => {
    // A click follows its pointerup at once; an aim left after that belongs to no tap.
    if (guard.intent) {
      if (guard.intentTimer) clearTimeout(guard.intentTimer);
      guard.intentTimer = setTimeout(dropIntent, 300);
    }
    release();
  }, { capture: true, passive: true });
  window.addEventListener("pointercancel", () => {
    // A cancelled press is the owner panning the rail: no tap, and they now aim at what they see.
    dropIntent();
    guard.moved = null;
    release();
  }, { capture: true, passive: true });
  window.addEventListener("blur", release);
}

/** Slides each bot from where it was drawn to its new place (skipped when motion is reduced). */
function slideMoved(ledbar: HTMLElement, before: readonly ShownRect[]): void {
  if (reduced()) return;
  const was = new Map(before.map((r) => [r.target ?? "", r.left]));
  for (const el of Array.from(ledbar.querySelectorAll<HTMLElement>("button.led"))) {
    if (typeof el.animate !== "function") return;
    const from = was.get(el.dataset.bot ?? "");
    const opts: KeyframeAnimationOptions = { duration: RAIL_MOVE_MS, easing: "cubic-bezier(0.2, 0.8, 0.22, 1)" };
    if (from === undefined) {
      el.animate([{ opacity: 0 }, { opacity: 1 }], opts);
      continue;
    }
    const dx = from - el.getBoundingClientRect().left;
    if (Math.abs(dx) > 0.5) el.animate([{ transform: `translateX(${dx}px)` }, { transform: "translateX(0px)" }], opts);
  }
}

function orderedEntries(state: DeckState, unread?: ChatUnreadSummary) {
  const entries = state.botRailEntries();
  // Settings and a direct drag both save an explicit order. Reset restores recency.
  const sorted = state.railPrefs.order.length ? entries
    : orderByNewestMessage(entries, e => e.bot.name, unread?.lastAtByAgent);
  return orderPinnedFirst(sorted, e => e.bot.name, state.railPrefs.pinned);
}

export function renderLedBar(
  state: DeckState,
  onFilter: (bot: string | null) => void,
  contact?: (agent: string) => void,
  unread?: ChatUnreadSummary,
  actions?: RailSnapshot["actions"],
): void {
  const ledbar = $("ledbar");
  const snapshot: RailSnapshot = railSnapshots.get(ledbar) ?? {
    key: "",
    filter: onFilter,
    order: [],
    pinnedKeys: new Set<string>(),
    orderSince: 0,
    pending: false,
    guard: { heldSince: 0, quietUntil: 0, timer: null, moved: null, intent: null, intentTimer: null },
  };
  snapshot.contact = contact;
  snapshot.filter = onFilter;
  snapshot.actions = actions;
  snapshot.state = state;
  snapshot.unread = unread;
  railSnapshots.set(ledbar, snapshot);
  installGuard(ledbar, snapshot);
  const guard = snapshot.guard;
  if (actions) {
    installRailLongPress(ledbar, {
      setOpen: (open, pinChanged) => {
        if (open) {
          guard.heldSince = 0;
          return;
        }
        // Closing the menu waits like lifting a finger; an explicit pin toggle settles promptly
        // while keeping the #441 late-tap protection active for taps immediately after the move.
        guard.quietUntil = now() + (pinChanged ? 120 : RAIL_SETTLE_MS);
        flushLater(ledbar, snapshot);
      },
      isPinned: (bot) => {
        const k = normalizeAgentKey(bot);
        return (snapshot.state?.railPrefs.pinned ?? []).some((p) => normalizeAgentKey(p) === k);
      },
      togglePin: (bot) => snapshot.actions?.togglePin(bot),
      reorder: (from, to) => {
        // The user already saw the final slots during the drag. Do not replay a
        // slide or redirect the next tap to a bot that used to occupy that slot.
        guard.moved = null;
        guard.intent = null;
        guard.quietUntil = 0;
        snapshot.actions?.reorder(snapshot.order, from, to);
      },
      openChat: (bot) => (snapshot.contact ? snapshot.contact(bot) : snapshot.filter(bot)),
      displayName: resolveAgentDisplayName,
      keepAlive: () => {
        guard.heldSince = now();
      },
    }, () => vibrateIfActive(8));
  }
  const at = now();
  if (((guard.heldSince > 0 && at - guard.heldSince <= RAIL_HOLD_MAX_MS) || railPinMenuOpen()) && snapshot.key) {
    // Rebuilding under a finger or open context menu would disrupt the interaction: defer until settled.
    snapshot.pending = true;
    return;
  }
  const desired = orderedEntries(state, unread);
  const desiredPinnedKeys = new Set(desired.filter((e) => e.pinned).map((e) => normalizeAgentKey(e.bot.name)));
  const frozen = snapshot.order.length > 0 && guardBusy(guard, at);
  const entries = frozen ? keepShownOrder(desired, (e) => e.bot.name, snapshot.order) : desired;
  const activePinnedKeys = frozen ? snapshot.pinnedKeys : desiredPinnedKeys;
  const names = entries.map((e) => e.bot.name);
  const pinsChangedWhileFrozen =
    frozen &&
    (desiredPinnedKeys.size !== activePinnedKeys.size ||
      [...desiredPinnedKeys].some((k) => !activePinnedKeys.has(k)));
  snapshot.pending = frozen && (!sameOrder(names, desired.map((e) => e.bot.name)) || pinsChangedWhileFrozen);
  flushLater(ledbar, snapshot);
  const show = state.shouldShowBotRail();
  const total = state.unsnoozed().length;
  const isEntryPinned = (name: string) => activePinnedKeys.has(normalizeAgentKey(name));
  const pinCount = entries.filter((e) => isEntryPinned(e.bot.name)).length;
  const iconOnly = state.railPrefs.iconOnly === true;
  if (iconOnly) ledbar.dataset.railIconOnly = "true";
  else delete ledbar.dataset.railIconOnly;
  const key = JSON.stringify([getLocale(), state.filterBot, show, !!contact, total, pinCount, iconOnly, entries.map(({ bot, count, origin, offline, temporarilyVisible }) => {
    const m = resolveBotMotion(bot);
    const live = formatAgentLiveness(bot, state.clockOffsetMs);
    return [bot.name, isEntryPinned(bot.name), resolveAgentDisplayName(bot.name), bot.paused, bot.inProgress, m.kind, m.workerCount, count, avatarUrl(bot.name), bot.avatarKind, origin, offline, temporarilyVisible, agentUnreadCount(unread, bot.name), live?.liveness ?? "", live?.text ?? ""];
  })]);
  if (snapshot.key === key) { updateRailFade(); return; }
  snapshot.key = key;
  const moving = show && !ledbar.hidden && snapshot.order.length > 0 && !sameOrder(snapshot.order, names);
  const before = moving ? shownRects(ledbar) : null;
  const firstDraw = snapshot.order.length === 0;
  snapshot.order = show ? names : [];
  snapshot.pinnedKeys = show ? new Set(entries.filter((e) => isEntryPinned(e.bot.name)).map((e) => normalizeAgentKey(e.bot.name))) : new Set<string>();
  const oldScroll = ledbar.scrollLeft;
  const focus = ledbar.contains(document.activeElement) ? document.activeElement?.getAttribute("data-testid") : null;
  ledbar.hidden = !show;
  ledbar.replaceChildren();
  if (!show) {
    updateRailFade();
    return;
  }
  /** Runs a rail tap, honouring where a late tap was aimed (see RAIL_LATE_TAP_MS). */
  const activate = (e: MouseEvent, target: string | null) => {
    const intent = guard.intent;
    guard.intent = null;
    if (guard.intentTimer) clearTimeout(guard.intentTimer);
    guard.intentTimer = null;
    // A keyboard press (detail 0) always means the focused bot.
    const chosen = intent && e.detail > 0 && now() - intent.at <= RAIL_LATE_TAP_MS + 1000 ? intent.target : target;
    if (chosen === null) snapshot.filter(null);
    else if (snapshot.contact) snapshot.contact(chosen);
    else snapshot.filter(chosen);
  };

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
  all.addEventListener("click", (e) => activate(e, null));
  ledbar.appendChild(all);

  let activeBtn: HTMLButtonElement | null = null;
  let shelf: HTMLElement | null = null;
  if (pinCount > 0) {
    shelf = document.createElement("span");
    shelf.className = "pin-shelf";
    shelf.setAttribute("role", "group");
    shelf.setAttribute("aria-label", t("rail.pin.shelf"));
    shelf.setAttribute("data-testid", "rail-pin-shelf");
    // Three or more visible pins switch to icon-only chips so recent bots keep horizontal room.
    if (pinCount >= 3) shelf.dataset.compact = "true";
    shelf.appendChild(pinGlyph("pin-shelf-icon"));
    ledbar.appendChild(shelf);
  }
  for (const entry of entries) {
    const { bot, count: n, origin, offline, temporarilyVisible } = entry;
    const pinned = isEntryPinned(bot.name);
    const isSelected = state.filterBot === bot.name;
    const motion = resolveBotMotion(bot);
    const working = motion.working;
    const led = n > 0 ? "needs-you" : bot.paused ? "paused" : (working || bot.inProgress > 0) ? "in-progress" : "idle";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "led";
    // A bot can have a pending question in one session and work in another.
    const unreadN = agentUnreadCount(unread, bot.name);
    // Pinned bots stay full contrast so the shelf stays scannable at a glance.
    const busy = working || (!bot.paused && bot.inProgress > 0);
    b.classList.toggle("quiet", n === 0 && !busy && unreadN === 0 && !pinned);
    b.dataset.led = led;
    b.dataset.working = String(busy);
    b.dataset.motion = motion.kind;
    b.dataset.workers = String(motion.workerCount);
    b.dataset.origin = origin;
    if (offline) b.dataset.offline = "true";
    if (temporarilyVisible) b.dataset.tempVisible = "true";
    if (pinned) b.dataset.pinned = "true";
    const live = formatAgentLiveness(bot, state.clockOffsetMs);
    if (live) b.dataset.liveness = live.liveness;
    if (unreadN > 0) {
      b.dataset.unread = "true";
      b.dataset.unreadCount = String(unreadN);
    }
    b.setAttribute("data-testid", `bot-led-${bot.name}`);
    b.dataset.bot = bot.name;
    b.setAttribute("aria-pressed", String(isSelected));
    const statuses: string[] = [];
    if (n) statuses.push(t("rail.status.needs-you") + " " + t("rail.count", { n }));
    if (motion.kind === "both" || motion.kind === "worker") statuses.push(railWorkerStatus(motion.kind, motion.workerCount));
    else if (motion.kind === "self") statuses.push(t("rail.status.self"));
    if (unreadN > 0) statuses.push(t("chat.unreadRail", { n: unreadN }));
    if (bot.paused) statuses.push(t("rail.status.paused"));
    if (offline && n === 0) statuses.push(t("rail.status.offline"));
    if (live) statuses.push(live.text);
    if (temporarilyVisible) statuses.push(t("rail.status.tempVisible"));
    if (pinned) statuses.push(t("rail.status.pinned"));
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
    if (live) {
      const pip = document.createElement("span");
      pip.className = "led-liveness";
      pip.dataset.liveness = live.liveness;
      pip.setAttribute("data-testid", `bot-liveness-${bot.name}`);
      pip.setAttribute("aria-hidden", "true");
      face.appendChild(pip);
    }
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = displayName;
    b.append(face, name);
    if (n > 0 || isSelected) {
      const c = document.createElement("span");
      c.className = "cnt";
      c.textContent = String(n);
      b.appendChild(c);
    }
    b.addEventListener("click", (e) => activate(e, bot.name));
    (pinned && shelf ? shelf : ledbar).appendChild(b);
    if (isSelected) activeBtn = b;
  }
  ledbar.scrollLeft = oldScroll;
  if (focus) Array.from(ledbar.querySelectorAll("button")).find(b => b.dataset.testid === focus)?.focus({preventScroll: true});
  if (activeBtn && typeof activeBtn.scrollIntoView === "function") {
    activeBtn.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  if (before) {
    const movedAt = now();
    // The order just replaced had time to be seen: a late tap is read against it. One that flashed
    // by (two moves close together) was not: keep reading against the one seen before it.
    if (movedAt - snapshot.orderSince >= RAIL_SEEN_MS) guard.moved = { at: movedAt, rects: before };
    else if (guard.moved) guard.moved = { at: movedAt, rects: guard.moved.rects };
    slideMoved(ledbar, before);
  }
  if (before || firstDraw) snapshot.orderSince = now();
  updateRailFade();
}

/**
 * Returns the currently visible top-rail bot names in exact screen display order (excluding hidden
 * bots), falling back to the computed rail order if the rail has not painted yet.
 */
export function getDisplayedRailAgents(state: DeckState, unread?: ChatUnreadSummary): string[] {
  const ledbar = document.getElementById("ledbar");
  const snapshot = ledbar ? railSnapshots.get(ledbar) : undefined;
  if (snapshot && snapshot.order.length > 0 && ledbar && !ledbar.hidden) {
    return snapshot.order.slice();
  }
  if (!state.shouldShowBotRail()) return [];
  return orderedEntries(state, unread).map(e => e.bot.name);
}
