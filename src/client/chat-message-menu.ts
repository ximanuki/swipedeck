// Message menu for the agent chat feed (#414): long press (touch / pen), right click (mouse),
// and a keyboard trigger per row. Also owns the "select text" mode that hands selection back to
// the platform. DOM is built with createElement / textContent only; message ids never enter a
// CSS selector string.
import { STARTER_CHAT_REACTIONS, CHAT_EMOJI_PALETTE, type ChatReaction } from "../shared/agent-chat";
import { t } from "./i18n";
import { overlays } from "./overlay-stack";
import { icon } from "./icons";

export type MenuAction = "reply" | "copy" | "copyLink" | "select";
export interface MenuRect { left: number; top: number; right: number; bottom: number }
export interface MenuPlacement { left: number; top: number; side: "above" | "below" | "over" | "beside" }

export const LONG_PRESS_MS = 400;
/** Same slop as the header pull (`HEADER_PULL_SLOP_PX`). */
export const LONG_PRESS_SLOP_PX = 10;
/** A press that lands this soon after the feed scrolled is a fling-stopping tap, not a hold. */
export const SCROLL_QUIET_MS = 150;
/** A pressed bubble is brought forward at most this share of the sheet's height; the rest fades. */
export const LIFT_MAX_SHARE = 0.42;
/** Card to bubble, and the wider clearance kept to the neighbouring rows, so the card reads as the bubble's. */
const MENU_GAP = 6;
/** The lift scale of a whole bubble (65-chat-quote.css `scale: 1.025`), grown from its outer edge. */
const LIFT_SCALE = 1.025;
const ROOM_GAP = 20;
/** A copy shows at least this many lines; a screen too short for that beside the card stacks nothing. */
const PREVIEW_MIN_LINES = 2;
/** A copy narrowed to make room for the card beside it keeps at least this many em of text per line. */
const PREVIEW_MIN_EM = 10;
/** A preview keeps about the bubble's own side margin (16-18px) to the header and the composer. */
const PREVIEW_INSET_MIN = 16;
const PREVIEW_INSET_MAX = 18;
/** The centred card keeps this much air to the header's rule and the composer's frame. */
const CENTRED_GAP = 2;
/** The compact card never gets shorter than one 44px row (plus its padding and border): it scrolls. */
const CENTRED_MIN_HEIGHT = 52;
/** A centred card taller than the room between the header and the composer may lie over them (both
 *  dimmed), keeping this much air to the sheet's edges. */
const SHEET_GAP = 8;
/** A reaction bar beside the card shows at least two emoji and the picker button. The widest sheet on a
 *  phone on its side (520px) always has that much room on one side of the card. */
const PILL_MIN_WIDTH = 144;

/** The tallest height up to `room` that cuts the card through the middle of a row (never between two
 *  rows), so a scrolling card always shows that more rows follow. */
function peekHeight(menu: HTMLElement, room: number): number {
  const rows = Array.from(menu.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el.offsetHeight > 0);
  let best = 0;
  for (const el of rows) {
    const mid = menu.clientTop + el.offsetTop + el.offsetHeight / 2;
    if (mid <= room + 0.5) best = mid;
    else break;
  }
  return Math.round(Math.max(Math.min(room, CENTRED_MIN_HEIGHT), best));
}

/**
 * Pure placement used by the menu and its unit tests. All rects share one coordinate space.
 * `bubble` is the visible part of the pressed bubble; `bounds` is where the menu may go (the whole
 * dimmed sheet, so a menu may cover the header or the composer, never the bubble). The vertical
 * card opens just below the bubble's row (its time line included), then above it, then below the
 * bubble itself, and only over a bubble taller than the screen.
 */
export function placeMenu(input: {
  bubble: MenuRect;
  bounds: MenuRect;
  menu: { width: number; height: number };
  align: "start" | "end";
  pointer?: { x: number; y: number };
  gap?: number;
  margin?: number;
  /** Bottom of the bubble's own row (its time / status line): a menu below starts under it. */
  belowFrom?: number;
}): MenuPlacement {
  const { bubble, bounds, menu, align, pointer } = input;
  const gap = input.gap ?? 8;
  const margin = input.margin ?? 8;
  const minTop = bounds.top + margin;
  const maxTop = bounds.bottom - margin - menu.height;
  const belowFrom = Math.max(bubble.bottom, input.belowFrom ?? bubble.bottom);
  let side: MenuPlacement["side"];
  let top: number;
  if (belowFrom + gap <= maxTop) {
    side = "below";
    top = belowFrom + gap;
  } else if (bubble.top - gap - menu.height >= minTop) {
    side = "above";
    top = bubble.top - gap - menu.height;
  } else if (bubble.bottom + gap <= maxTop) {
    side = "below";
    top = bubble.bottom + gap;
  } else {
    side = "over";
    const visibleTop = Math.max(bubble.top, bounds.top);
    const visibleBottom = Math.min(bubble.bottom, bounds.bottom);
    const y = pointer ? pointer.y : (visibleTop + visibleBottom) / 2;
    top = y + gap * 2;
    if (top > maxTop) top = y - menu.height - gap * 2;
  }
  top = Math.max(minTop, Math.min(top, maxTop));
  const minLeft = bounds.left + margin;
  const maxLeft = bounds.right - margin - menu.width;
  let left = align === "start" ? bubble.left : bubble.right - menu.width;
  left = maxLeft < minLeft ? minLeft : Math.max(minLeft, Math.min(left, maxLeft));
  // Left stays sub-pixel: the card's edge lines up with the bubble's (rim included) on 2x screens.
  return { left, top: Math.round(top), side };
}

/**
 * Pure stacking of the reaction bar and the card around a bubble that keeps its place, all inside
 * `lo`..`hi` and `gap` apart: the bar above and the card below; both below; the card above and the
 * bar below; both above. `null` when none fits, so nothing ever covers the bubble.
 */
export function stackAround(input: {
  bubble: { top: number; bottom: number };
  /** Bottom of the bubble's attachments and reactions, kept clear when there is room for it. */
  belowFrom?: number;
  lo: number;
  hi: number;
  card: number;
  pill: number;
  gap: number;
}): { cardTop: number; pillTop: number; side: "above" | "below" } | null {
  const { bubble, lo, hi, card, pill, gap } = input;
  const pillAbove = bubble.top - gap - pill;
  const cardAbove = bubble.top - gap - card;
  const starts = [Math.max(bubble.bottom, input.belowFrom ?? bubble.bottom), bubble.bottom].map((y) => y + gap);
  for (const y of starts) {
    if (pillAbove >= lo && y + card <= hi) return { side: "below", cardTop: y, pillTop: pillAbove };
    if (y + pill + gap + card <= hi) return { side: "below", cardTop: y + pill + gap, pillTop: y };
  }
  for (const y of starts) if (cardAbove >= lo && y + pill <= hi) return { side: "above", cardTop: cardAbove, pillTop: y };
  if (pillAbove - gap - card >= lo) return { side: "above", cardTop: pillAbove - gap - card, pillTop: pillAbove };
  return null;
}

/** Text line fragments merged into lines (bold runs and links overlap their line by more than half). */
function lineRows(lines: Array<{ top: number; bottom: number }>): Array<{ top: number; bottom: number }> {
  const rows: Array<{ top: number; bottom: number }> = [];
  for (const r of [...lines].filter((l) => l.bottom > l.top).sort((a, b) => a.top - b.top)) {
    const last = rows[rows.length - 1];
    if (last && r.top < last.bottom - (r.bottom - r.top) / 2) last.bottom = Math.max(last.bottom, r.bottom);
    else rows.push({ top: r.top, bottom: r.bottom });
  }
  return rows;
}

/**
 * Pure cut for a preview taller than its room (#414 R6/R8): the last whole line that ends by `limit`
 * is kept, cut `lead` px under it (the space over the first line, so top and bottom match) but never
 * into the next line; without `lead`, in the middle of the gap. Markdown blocks (lists, code, tables)
 * are lines too: the cut never runs through one of their lines. `null` when not even one line fits.
 */
export function lineAlignedBottom(lines: Array<{ top: number; bottom: number }>, limit: number, lead?: number): number | null {
  const rows = lineRows(lines);
  let cut: number | null = null;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]!.bottom > limit + 0.01) break;
    const next = rows[i + 1];
    const under = lead ?? (next ? (next.top - rows[i]!.bottom) / 2 : 0);
    cut = Math.min(rows[i]!.bottom + Math.max(0, under), next ? next.top : Infinity, limit);
  }
  return cut;
}

/** Pure long-press movement rule: any travel beyond the slop is a scroll or a drag. */
export function classifyLongPressMove(start: { x: number; y: number }, now: { x: number; y: number }, slop = LONG_PRESS_SLOP_PX): "hold" | "cancel" {
  return Math.hypot(now.x - start.x, now.y - start.y) > slop ? "cancel" : "hold";
}

/**
 * Pure "nearest" reveal for a bubble that sits outside the feed's visible box: how far the feed's
 * scrollTop must move so the bubble's near edge lands `pad` px inside (top edge first when the
 * bubble is taller than the feed). 0 when it already overlaps the visible box.
 */
export function feedRevealDelta(view: { top: number; bottom: number }, bubble: { top: number; bottom: number }, pad = 8): number {
  if (bubble.top < view.top + pad && bubble.bottom <= view.top + pad) return bubble.top - (view.top + pad);
  if (bubble.top >= view.bottom - pad) {
    const alignBottom = bubble.bottom - (view.bottom - pad);
    const alignTop = bubble.top - (view.top + pad);
    return Math.min(alignBottom, alignTop);
  }
  return 0;
}

/**
 * Pure room rule (eval P2-B5): how far the neighbouring rows must slide away so a menu at
 * `menu` (client px) keeps `gap` px clear of them. `prevBottom` / `nextTop` are the layout edges
 * of the row before / after the pressed one; `undefined` when there is none. Never negative.
 */
export function menuRoom(
  side: MenuPlacement["side"],
  menu: { top: number; bottom: number },
  neighbours: { prevBottom?: number; nextTop?: number },
  gap = 8,
): { before: number; after: number } {
  const before = side === "above" && neighbours.prevBottom !== undefined ? Math.ceil(neighbours.prevBottom - (menu.top - gap)) : 0;
  const after = side === "below" && neighbours.nextTop !== undefined ? Math.ceil(menu.bottom + gap - neighbours.nextTop) : 0;
  return { before: Math.max(0, before), after: Math.max(0, after) };
}

/** Elements that keep their own press / long-press behaviour. */
export const PRESS_EXCLUDED = "a,button,img,input,textarea,select,video,audio,summary,label";
/**
 * A link or an image (an image link included) inside a bubble: a touch long press on it opens the
 * message menu, as on any other part of the bubble, instead of the platform's link menu (a plain
 * tap still follows the link). A right click there keeps the browser's own link menu.
 */
export const BUBBLE_LINK = "a[href],img";

export interface MessageMenuOptions {
  dialog: HTMLDialogElement;
  feed: HTMLElement;
  selectBar: HTMLElement;
  selectDone: HTMLButtonElement;
  label: (action: MenuAction) => string;
  menuLabel: () => string;
  actionsFor: (id: string) => MenuAction[];
  reactionsFor: (id: string) => readonly ChatReaction[] | null;
  onReaction: (id: string, emoji: string) => void;
  triggerLabel: (id: string) => string;
  onAction: (action: MenuAction, id: string) => void;
  onSelectEnd: () => void;
  haptic?: () => void;
  now?: () => number;
}

interface Press {
  pointerId: number;
  x: number;
  y: number;
  row: HTMLElement;
  timer: number;
  /** Opens the menu for this hold (at the timer, or earlier at the platform's own long press). */
  fire: () => void;
}

const rowOf = (node: EventTarget | null): HTMLElement | null =>
  node instanceof Element ? node.closest<HTMLElement>(".thread-line[data-msg-id]") : null;
const copyOf = (node: EventTarget | null): HTMLElement | null =>
  node instanceof Element ? node.closest<HTMLElement>(".thread-copy") : null;
const excluded = (node: EventTarget | null) => node instanceof Element && !!node.closest(PRESS_EXCLUDED);
/** Excluded for a touch press: as above, but a link or an image inside a bubble is the bubble's. */
const touchExcluded = (node: EventTarget | null) => {
  if (!(node instanceof Element)) return false;
  for (let hit = node.closest(PRESS_EXCLUDED); hit; hit = hit.parentElement?.closest(PRESS_EXCLUDED) ?? null) {
    if (!hit.matches(BUBBLE_LINK) || !hit.parentElement?.closest(".thread-copy")) return true;
  }
  return false;
};

export function createMessageMenu(o: MessageMenuOptions) {
  const now = o.now ?? (() => performance.now());
  const { dialog, feed } = o;
  const menu = document.createElement("div");
  menu.className = "chat-msg-menu";
  menu.id = "agentMsgMenu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("data-testid", "chat-msg-menu");
  menu.hidden = true;
  // The dimmed sheet behind the menu: one box over the pressed bubble whose spread shadow covers
  // everything else, so the bubble stays sharp without being lifted out of the feed's layout or
  // stacking. It never takes a press; outside presses are handled on the dialog below.
  const scrim = document.createElement("div");
  scrim.className = "chat-msg-scrim";
  scrim.setAttribute("aria-hidden", "true");
  scrim.setAttribute("data-testid", "chat-msg-scrim");
  scrim.hidden = true;
  // Under the dim, over the parts of a cut or capped bubble outside its box: there the sheet reads
  // empty (dimmed like the rest), so the box keeps its own corners instead of showing a sliced body.
  const cover = document.createElement("div");
  cover.className = "chat-msg-cover";
  cover.setAttribute("aria-hidden", "true");
  cover.setAttribute("data-testid", "chat-msg-cover");
  cover.hidden = true;
  // A bubble that does not fit where it is (cut by the header or the composer, or taller than the
  // cap) is shown as a copy from its first line, over the dim in the cut-out: whole when it fits,
  // otherwise cut between two lines with only its last line faded.
  const preview = document.createElement("div");
  preview.className = "chat-msg-preview";
  preview.setAttribute("aria-hidden", "true");
  preview.setAttribute("data-testid", "chat-msg-preview");
  preview.inert = true;
  preview.hidden = true;
  const pill = document.createElement("div");
  pill.className = "chat-reaction-pill";
  pill.setAttribute("role", "toolbar");
  pill.hidden = true;
  dialog.append(cover, scrim, preview, menu, pill);

  let openId: string | null = null;
  let openWidth = 0;
  let anchorPointer: { x: number; y: number } | undefined;
  let press: Press | null = null;
  let lastScrollAt = -Infinity;
  /** Scroll events caused by our own repaint (follow-to-bottom, restore) are not the user scrolling. */
  let programmaticUntil = 0;
  /** Feed offset when the menu opened: a late scroll event that did not move the feed is stale. */
  let openTop = 0;
  let lastTouchAt = -Infinity;
  let dismissedEvent: Event | null = null;
  let swallowUntil = 0;
  /** The finger whose hold opened the menu: its release's click is swallowed however long it held. */
  let heldPointer: number | null = null;
  /** The swallow armed at that release: a click it makes comes before any next press, or never. */
  let releaseArmed = false;
  let rovingId: string | null = null;
  let selectingId: string | null = null;
  /** Feed children slid out of the open menu's way (see makeRoom). */
  let roomed: HTMLElement[] = [];

  const rows = () => Array.from(feed.querySelectorAll<HTMLElement>(".thread-line[data-msg-id]"));
  const findRow = (id: string | null) => (id === null ? null : rows().find((r) => r.dataset.msgId === id) ?? null);
  const triggerOf = (row: HTMLElement | null) => row?.querySelector<HTMLButtonElement>(".thread-actions-trigger") ?? null;
  const triggers = () => Array.from(feed.querySelectorAll<HTMLButtonElement>(".thread-actions-trigger"));
  const items = () => [...(pill.hidden ? [] : pill.querySelectorAll<HTMLButtonElement>("button")),
    ...menu.querySelectorAll<HTMLButtonElement>("button")];
  const inMenu = (node: EventTarget | null) => node instanceof Node && (menu.contains(node) || pill.contains(node));

  /** A press that started on the open menu: only such a press (or the keyboard) runs an item. */
  let menuPressed = false;
  /** Watches the sheet and the feed while the menu is open (observed in open(), released in close()). */
  const sizeWatch = typeof ResizeObserver === "function" ? new ResizeObserver(() => onResize()) : null;
  const swallowNextClick = (ms = 800) => { swallowUntil = now() + ms; };
  window.addEventListener("click", (event) => {
    if (now() > swallowUntil) return;
    // The press's own click is spent either way: on the card it reaches the item, which ignores a
    // release it did not see start (menuPressed); a later tap anywhere is a tap again.
    swallowUntil = 0;
    releaseArmed = false;
    if (inMenu(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  const cancelPress = () => {
    if (!press) return;
    clearTimeout(press.timer);
    press = null;
  };

  function setRoving(id: string | null) {
    const all = triggers();
    if (!all.length) return;
    const current = all.find((b) => b.dataset.msgId === id) ?? all[all.length - 1]!;
    rovingId = current.dataset.msgId ?? null;
    for (const b of all) b.tabIndex = b === current ? 0 : -1;
  }

  function position() {
    const row = findRow(openId);
    if (!row) return close(false);
    const bubble = row.querySelector<HTMLElement>(".thread-copy") ?? row;
    const vv = window.visualViewport;
    const d = dialog.getBoundingClientRect();
    const feedRect = feed.getBoundingClientRect();
    const vvLeft = vv?.offsetLeft ?? 0;
    const vvTop = vv?.offsetTop ?? 0;
    const vvRight = vvLeft + (vv?.width ?? innerWidth);
    const vvBottom = vvTop + (vv?.height ?? innerHeight);
    // The whole screen is dimmed, so the card may cover the header or the composer.
    const bounds: MenuRect = {
      left: Math.max(d.left, vvLeft),
      top: Math.max(d.top, vvTop),
      right: Math.min(d.right, vvRight),
      bottom: Math.min(d.bottom, vvBottom),
    };
    // Only the part of the bubble the feed shows counts (a long bubble scrolled under the header).
    const view = {
      top: Math.max(feedRect.top + feed.clientTop, vvTop),
      bottom: Math.min(feedRect.top + feed.clientTop + feed.clientHeight, vvBottom),
    };
    menu.style.maxWidth = Math.max(120, bounds.right - bounds.left - 16) + "px";
    menu.style.left = "0px";
    menu.style.top = "0px";
    // The full card is measured first; only the centred card is made compact (below).
    menu.removeAttribute("data-compact");
    menu.style.removeProperty("max-height");
    // Layout size, not getBoundingClientRect: the entrance animation scales the card while it opens.
    const size = { width: menu.offsetWidth, height: menu.offsetHeight };
    const align = row.classList.contains("out") ? "end" : "start";
    const b = layoutRect(bubble, align);
    const rowRect = row.getBoundingClientRect();
    // The words column (bubble and attachments, not the time line): a card below starts right under
    // it, the same distance as a card above, and the row's own time line steps aside meanwhile.
    const contentBottom = Math.max(b.bottom, ...Array.from(row.children)
      .filter((el): el is HTMLElement => el instanceof HTMLElement && el !== bubble && !el.classList.contains("thread-meta"))
      .map((el) => el.getBoundingClientRect().bottom));
    // A bubble the feed shows whole and no taller than the cap is brought forward where it is. Any
    // other is previewed from its first line, at least its side margin away from the header and the
    // composer; taller than the room left by the card, it is cut in the gap between two lines, the
    // space under the last line matching the space over the first.
    const cap = Math.round((bounds.bottom - bounds.top) * LIFT_MAX_SHARE);
    const height = b.bottom - b.top;
    const bcs = getComputedStyle(bubble);
    const px = (v: string) => parseFloat(v) || 0;
    const padTop = px(bcs.paddingTop) + px(bcs.borderTopWidth);
    const padBottom = px(bcs.paddingBottom) + px(bcs.borderBottomWidth);
    const lineHeight = px(bcs.lineHeight) || px(bcs.fontSize) * 1.5;
    // The same margin above and below as the bubble keeps at its side of the feed.
    const sideMargin = align === "start" ? b.left - feedRect.left - feed.clientLeft : feedRect.right - feed.clientLeft - b.right;
    const inset = Math.max(PREVIEW_INSET_MIN, Math.min(PREVIEW_INSET_MAX, sideMargin));
    // Measured from the lines the eye sees: the header's bottom and the top of the first thing
    // under the feed (the composer, or the replying bar over it).
    let below = view.bottom;
    for (let el = feed.nextElementSibling; el; el = el.nextElementSibling) {
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.top >= view.bottom - 1) {
        const es = getComputedStyle(el);
        below = Math.min(r.top + (parseFloat(es.borderTopWidth) || 0) + (parseFloat(es.paddingTop) || 0), vvBottom);
        break;
      }
    }
    const pillHeight = pill.hidden ? 0 : pill.offsetHeight;
    const pillFloor = bounds.top + SHEET_GAP + pillHeight + MENU_GAP;
    const minTop = Math.max(view.top + inset, pillFloor);
    const maxBottom = below - inset;
    // The edge the eye sees: the lift rim (dark themes draw a 1px outline outside the bubble).
    const rim = parseFloat(getComputedStyle(dialog).getPropertyValue("--menu-rim")) || 0;
    // The room a box has over or under the card: the feed minus both margins, the card and its gap.
    const room = Math.max(0, maxBottom - minTop - size.height - MENU_GAP - 2 * rim);
    const twoLines = padTop + padBottom + PREVIEW_MIN_LINES * lineHeight;
    const lift = height * (LIFT_SCALE - 1) / 2;
    // The edges the bar and the card keep to, and the lowest line of what belongs to the bubble.
    const lo = bounds.top + SHEET_GAP;
    const hi = bounds.bottom - SHEET_GAP;
    const belowFrom = Math.min(contentBottom, view.bottom);
    const around = (top: number, bottom: number, from = bottom) =>
      stackAround({ bubble: { top, bottom }, belowFrom: from, lo, hi, card: size.height, pill: pillHeight, gap: MENU_GAP });
    const fitsAround = () => pillHeight
      ? !!around(b.top - rim - lift, b.bottom + rim + lift, belowFrom)
      : Math.max(b.top - bounds.top, bounds.bottom - b.bottom) >= size.height + MENU_GAP + SHEET_GAP + rim + lift;
    // The width the card takes beside the bubble, and the narrowest copy left next to it.
    const besideNeed = () => size.width + MENU_GAP + rim + 8;
    const minWidth = px(bcs.paddingLeft) + px(bcs.paddingRight) + px(bcs.borderLeftWidth) + px(bcs.borderRightWidth) + PREVIEW_MIN_EM * px(bcs.fontSize);
    const besideWidth = align === "start" ? bounds.right - besideNeed() - b.left : b.right - bounds.left - besideNeed();
    const besideFits = besideWidth >= Math.min(b.right - b.left - 0.5, minWidth);
    // A narrow phone with too little room between the header and the composer: the whole sheet is
    // dimmed, so the bar, the bubble and the card are stacked over it, in the compact rows if needed.
    const sheetRoom = () => hi - pillFloor - size.height - MENU_GAP - 2 * rim;
    const wanted = height <= cap + 0.5 ? Math.max(twoLines, height) : twoLines;
    let overDim = false;
    if (!besideFits && room < wanted) {
      if (!menu.dataset.picker && !fitsAround() && sheetRoom() < wanted) {
        menu.toggleAttribute("data-compact", true);
        size.width = menu.offsetWidth;
        size.height = menu.offsetHeight;
      }
      overDim = sheetRoom() >= Math.min(twoLines, height);
      if (!overDim) {
        menu.removeAttribute("data-compact");
        size.width = menu.offsetWidth;
        size.height = menu.offsetHeight;
      }
    }
    // Too short to stack a box and the card (a phone on its side): the card goes beside the bubble,
    // never on its words, and the bubble is a copy from its first line using the full height.
    const sideways = room < twoLines && !overDim;
    const whole = fitsAround() && !sideways && b.top >= view.top - 0.5 && b.bottom <= view.bottom + 0.5 && height <= cap + 0.5;
    let hole: MenuRect = { ...b };
    let cutAt = 0;
    // A screen too small even for that: no copy, only the card, centred over the dim.
    let menuOnly = false;
    let cardTopMin = 0;
    let cardTopMax = 0;
    // The card beside the bubble is taller than the room between the header and the composer.
    let overSheet = false;
    if (!whole) {
      let left = b.left;
      let right = b.right;
      let limit = overDim ? sheetRoom() : room;
      if (sideways) {
        // Beside the bubble the card keeps a gap to the header and to the composer. A card too tall for
        // that (a fourth row, a short screen) takes the compact rows; still too tall, it is centred on
        // that room and lies over the header and the composer too (both dimmed), inside the sheet, and
        // past the sheet it scrolls, cut through the middle of a row so the next one peeks out. The
        // bubble stays lifted beside it either way.
        const band = below - view.top;
        if (size.height + 2 * MENU_GAP > band) {
          menu.toggleAttribute("data-compact", true);
          size.height = menu.offsetHeight;
          if (size.height + 2 * CENTRED_GAP > band) {
            overSheet = true;
            const sheet = bounds.bottom - bounds.top - 2 * SHEET_GAP;
            if (size.height > sheet + 0.5) menu.style.maxHeight = peekHeight(menu, Math.max(CENTRED_MIN_HEIGHT, sheet)) + "px";
          }
          size.width = menu.offsetWidth;
          size.height = menu.offsetHeight;
        }
        // The card beside the bubble's open side (right of an agent bubble, left of an owner's),
        // inside the sheet; a copy narrower than the bubble only when that side is short of it.
        const need = besideNeed();
        if (align === "start") right = Math.min(b.right, bounds.right - need);
        else left = Math.max(b.left, bounds.left + need);
        limit = Math.max(0, maxBottom - minTop - 2 * rim);
        // The width floor only bounds a copy that had to be narrowed: a bubble already narrower
        // than that (an "OK", a lone link) is copied at its own width.
        const narrowed = right - left < b.right - b.left - 0.5;
        menuOnly = (narrowed && right - left < minWidth) || limit < twoLines;
        if (overSheet) {
          // Centred on the room between the header and the composer, so it lies over both by the
          // same amount; kept 8px inside the sheet.
          const centred = (view.top + below - size.height) / 2;
          cardTopMin = cardTopMax = Math.max(bounds.top + SHEET_GAP, Math.min(centred, bounds.bottom - SHEET_GAP - size.height));
        } else {
          // The card's lowest top: the same air to the composer's frame as the copy keeps to the
          // header (its side margin), or the room split evenly above and below when that is short.
          const edge = Math.min(inset + rim, Math.max(0, (below - view.top - size.height) / 2));
          cardTopMin = view.top;
          cardTopMax = Math.max(view.top, below - edge - size.height);
        }
      }
      if (!menuOnly) {
        // The copy is laid out first, then cut on its own lines: Markdown blocks, quote frames and
        // right-to-left text sit exactly as they do in the copy, so the cut never crosses a line.
        const copy = buildPreview(bubble, bcs, { ...b, left, right });
        const c0 = copy.getBoundingClientRect();
        const lines = textLines(copy).map((r) => ({ top: r.top - c0.top, bottom: r.bottom - c0.top }));
        let boxHeight = copy.offsetHeight + padTop + padBottom;
        if (boxHeight > limit + 0.5) {
          const lead = lines.length ? Math.max(0, Math.min(...lines.map((l) => l.top))) : 0;
          const cut = lineAlignedBottom(lines, Math.max(0, limit - padTop - padBottom), lead);
          if (cut === null) menuOnly = true;
          else {
            cutAt = Math.max(0, cut);
            boxHeight = cutAt + padTop + padBottom;
          }
        }
        const own = Math.max(minTop + rim, Math.min(b.top, maxBottom - rim - boxHeight));
        let top: number;
        if (sideways) {
          // Beside the card: a cut copy fills the height from the top margin; a short one is lifted
          // where it is when it fits between the header and the composer (never over its
          // neighbours), else brought just inside the margins. The card moves, not the copy.
          const inPlace = b.top - rim >= Math.max(view.top, pillFloor) - 0.5 && b.top + boxHeight + rim <= below + 0.5;
          top = cutAt > 0 ? minTop + rim : inPlace ? b.top : own;
        } else if (overDim) {
          // As near its own place as the bar above it and the card below it allow.
          top = Math.max(pillFloor + rim, Math.min(b.top, hi - size.height - MENU_GAP - rim - boxHeight));
        } else {
          // A copy that fits stays near its own place when the card still fits beside it. A cut one
          // (or one with no room for the card where it is) and its card form one group, centred
          // between the two margins so neither the header nor the composer side is left empty.
          const need = MENU_GAP + size.height + rim;
          const fitsOwn = maxBottom - (own + boxHeight + rim) >= need || own - rim - minTop >= need;
          top = cutAt > 0 || !fitsOwn
            ? minTop + rim + Math.max(0, (maxBottom - minTop) - (boxHeight + 2 * rim + MENU_GAP + size.height)) / 2
            : own;
          // Its own place leaves the bar no room of its own: just under the bar, the card below it.
          if (pillHeight && !around(top - rim, top + boxHeight + rim)) top = minTop + rim;
        }
        hole = { left, right, top, bottom: top + boxHeight };
      }
    }
    if (whole || menuOnly) {
      preview.hidden = true;
      preview.replaceChildren();
    }
    const fades = cutAt > 0 && !menuOnly;
    // A whole bubble with motion also grows slightly from its outer edge and vertical centre.
    // The card lines up with the edge the eye sees, rim and scale included.
    const moving = matchMedia("(prefers-reduced-motion: no-preference)").matches && document.body.dataset.userMotion !== "off";
    const grow = whole && moving ? LIFT_SCALE - 1 : 0;
    const base = hole.bottom > hole.top ? hole : b;
    const growY = ((base.bottom - base.top) * grow) / 2;
    const growX = (base.right - base.left) * grow;
    const seen: MenuRect = {
      left: base.left - rim - (align === "end" ? growX : 0),
      right: base.right + rim + (align === "start" ? growX : 0),
      top: base.top - rim - growY,
      bottom: base.bottom + rim + growY,
    };
    let placed: MenuPlacement;
    let stack: ReturnType<typeof stackAround> = null;
    const lowest = () => hi - size.height;
    // Where the bar goes when it cannot lie over the card: which side of it, and how high.
    let pillLeft = true;
    let pillAside = lo;
    if (menuOnly) {
      // Compact rows (44px, the tap-target floor) and tighter padding, centred between the header's
      // rule and the composer's frame. Taller than that room, it lies over them too (both dimmed) so
      // every row shows; taller than the sheet, it scrolls inside itself, cut through the middle of a
      // row so the next one peeks out and the rest reads as more.
      menu.toggleAttribute("data-compact", true);
      menu.style.removeProperty("max-height");
      // Too narrow for the bar beside the card: the card keeps to the room under the bar.
      const under = pillHeight > 0 && (bounds.right - bounds.left - menu.offsetWidth) / 2 - SHEET_GAP - MENU_GAP < PILL_MIN_WIDTH;
      const sheet = hi - (under ? pillFloor : lo);
      if (menu.offsetHeight > sheet + 0.5) menu.style.maxHeight = peekHeight(menu, Math.max(CENTRED_MIN_HEIGHT, sheet)) + "px";
      size.width = menu.offsetWidth;
      size.height = menu.offsetHeight;
      const band = below - view.top - 2 * CENTRED_GAP;
      const top = (view.top + below - size.height) / 2;
      const inBand = size.height <= band + 0.5;
      const centred = Math.max(inBand ? view.top + CENTRED_GAP : lo, Math.min(top, inBand ? below - CENTRED_GAP - size.height : lowest()));
      placed = {
        left: (bounds.left + bounds.right - size.width) / 2,
        top: Math.round(under ? Math.min(Math.max(centred, pillFloor), Math.max(pillFloor, lowest())) : centred),
        side: "over",
      };
      // Nothing is cut out of the dim: a point at the card's centre casts it over the whole sheet.
      const cx = placed.left + size.width / 2;
      const cy = placed.top + size.height / 2;
      hole = { left: cx, right: cx, top: cy, bottom: cy };
    } else if (sideways) {
      const left = align === "start" ? seen.right + MENU_GAP : seen.left - MENU_GAP - size.width;
      // Top-aligned with the copy's edge; moved only as far as the composer (or the sheet's edge) needs.
      let top = Math.max(cardTopMin, Math.min(seen.top, cardTopMax));
      // The bar lies over the copy and the card. A card that reaches higher leaves it the width over the
      // copy, or the card's far side when the copy is short; with neither, the card comes down under it.
      const sides = [left - bounds.left, bounds.right - left - size.width].map((w) => w - MENU_GAP - SHEET_GAP);
      const overCopy = sides[align === "start" ? 0 : 1]! >= PILL_MIN_WIDTH;
      pillLeft = (align === "start") === overCopy;
      pillAside = overCopy ? seen.top - MENU_GAP - pillHeight : lo;
      if (pillHeight && Math.max(...sides) < PILL_MIN_WIDTH) top = Math.max(top, Math.min(pillFloor, lowest()));
      placed = { left, top: Math.round(top), side: "beside" };
    } else {
      placed = placeMenu({
        bubble: seen,
        bounds,
        menu: { width: size.width, height: size.height },
        align,
        pointer: anchorPointer,
        gap: MENU_GAP,
        belowFrom: whole ? belowFrom : seen.bottom,
      });
      if (pillHeight) {
        stack = around(seen.top, seen.bottom, whole ? belowFrom : seen.bottom);
        if (stack) placed = { left: placed.left, top: Math.round(stack.cardTop), side: stack.side };
      }
    }
    const dx = d.left + dialog.clientLeft;
    const dy = d.top + dialog.clientTop;
    if (pillHeight) {
      let from = bounds.left + SHEET_GAP;
      let to = bounds.right - SHEET_GAP;
      let y = stack ? stack.pillTop : Math.min(placed.top, menuOnly ? placed.top : seen.top) - MENU_GAP - pillHeight;
      if (!stack && y < lo - 0.5) {
        if (pillLeft) to = placed.left - MENU_GAP;
        else from = placed.left + size.width + MENU_GAP;
        y = pillAside;
      }
      const width = Math.min(364, to - from);
      const x = Math.max(from, Math.min(to - width, align === "start" ? seen.left : seen.right - width));
      pill.style.width = width + "px";
      pill.style.left = x - dx + "px";
      pill.style.top = Math.min(y, hi - pillHeight) - dy + "px";
    }
    menu.style.left = placed.left - dx + "px";
    menu.style.top = placed.top - dy + "px";
    menu.dataset.side = placed.side;
    menu.dataset.align = align;
    // A card that still lies on the brought-forward bubble gets more contrast and a deeper shadow.
    // The centred card has no bubble shown under it (its cut-out is a point): the usual card.
    const overlaps = !menuOnly && placed.top < hole.bottom && placed.top + size.height > hole.top &&
      placed.left < hole.right && placed.left + size.width > hole.left;
    menu.toggleAttribute("data-overlap", overlaps);
    // Only a bubble shown whole is scaled up (from its outer edge, so it stays flush with the card);
    // a redrawn or faded one keeps its place and gets the shadow only.
    row.dataset.menuLift = whole ? "scale" : "flat";
    // The row's time line would sit between a card (or the bar) below and the bubble: it steps aside while open.
    row.toggleAttribute("data-menu-below", whole && (placed.side === "below" || (!!stack && stack.pillTop > seen.top)));
    spotlight(bubble, { hole, align, whole, previewed: !whole && !menuOnly, empty: menuOnly, cutAt, fades, seen: { left: b.left, right: b.right, top: Math.max(b.top, view.top), bottom: Math.min(b.bottom, view.bottom) }, moved: Math.abs(hole.top - b.top) > 0.5 }, dx, dy);
    makeRoom(row, rowRect, placed, size.height);
  }

  /** Client rects of every line fragment of the bubble's text (one per line and inline run). */
  function textLines(el: HTMLElement): DOMRect[] {
    const out: DOMRect[] = [];
    const range = document.createRange();
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.nodeValue?.trim()) continue;
      range.selectNodeContents(n);
      for (const r of Array.from(range.getClientRects())) if (r.height > 0 && r.width > 0) out.push(r);
    }
    return out;
  }

  /** The bubble's untransformed box in client px (the lift scale keeps its outer edge and vertical centre). */
  function layoutRect(el: HTMLElement, align: "start" | "end"): MenuRect {
    const r = el.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (Math.abs(r.width - w) < 1 && Math.abs(r.height - h) < 1) return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    const cy = (r.top + r.bottom) / 2;
    const left = align === "start" ? r.left : r.right - w;
    return { left, top: cy - h / 2, right: left + w, bottom: cy + h / 2 };
  }

  /**
   * Lays out the preview: the box takes the bubble's fill, padding, border and corners; inside it the
   * bubble itself is copied (classes, `dir` and all, ids and test ids dropped) with its own box
   * cleared, so Markdown, quote-frame and right-to-left rules apply to the copy exactly as to the
   * bubble. Placed at the bubble's width so its lines can be measured before it is cut.
   */
  function buildPreview(bubble: HTMLElement, cs: CSSStyleDeclaration, b: MenuRect): HTMLElement {
    preview.replaceChildren();
    preview.className = "chat-msg-preview";
    const p = preview.style;
    for (const c of ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomLeftRadius", "borderBottomRightRadius",
      "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
      "borderTopStyle", "borderRightStyle", "borderBottomStyle", "borderLeftStyle", "borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor"] as const) p[c] = cs[c];
    const shape = cs.getPropertyValue("corner-shape");
    if (shape) p.setProperty("corner-shape", shape);
    else p.removeProperty("corner-shape");
    p.setProperty("--menu-bubble-bg", cs.backgroundColor);
    const copy = bubble.cloneNode(true) as HTMLElement;
    for (const el of [copy, ...Array.from(copy.querySelectorAll("[id], [data-testid]"))]) {
      el.removeAttribute("id");
      el.removeAttribute("data-testid");
    }
    // Type and colour as computed on the bubble (owner, state and theme variants included). Not the
    // line height: the copy keeps the bubble's class and so its unitless rule, which smaller type
    // inside (code, tables) scales from; a computed px here would make those lines taller.
    const k = copy.style;
    for (const c of ["color", "fontFamily", "fontSize", "fontWeight", "letterSpacing", "whiteSpace", "overflowWrap", "lineBreak", "textAlign", "fontFeatureSettings"] as const) k[c] = cs[c];
    k.setProperty("text-wrap", cs.getPropertyValue("text-wrap"));
    copy.classList.add("chat-msg-preview-copy");
    copy.removeAttribute("data-cut");
    preview.append(copy);
    // Measured hidden at the bubble's own width; spotlight() places it.
    p.left = "0px";
    p.top = "0px";
    p.width = Math.max(0, b.right - b.left) + "px";
    p.removeProperty("height");
    preview.hidden = false;
    return copy;
  }

  /**
   * Cuts the dim around the brought-forward box with the bubble's own corners; its outline and drop
   * are the same box's shadows. For a preview, a cover under the dim paints the real bubble's visible
   * part as empty sheet, and the copy (opaque fill, the bubble's padding and type) sits in the cut-out.
   */
  function spotlight(bubble: HTMLElement, o: { hole: MenuRect; align: "start" | "end"; whole: boolean; previewed: boolean; empty: boolean; cutAt: number; fades: boolean; seen: MenuRect; moved: boolean }, dx: number, dy: number) {
    const { hole } = o;
    const place = (el: HTMLElement, r: { left: number; top: number; right: number; bottom: number }) => {
      el.style.left = r.left - dx + "px";
      el.style.top = r.top - dy + "px";
      el.style.width = Math.max(0, r.right - r.left) + "px";
      el.style.height = Math.max(0, r.bottom - r.top) + "px";
    };
    const s = scrim.style;
    place(scrim, hole);
    const cs = getComputedStyle(bubble);
    const corners = ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomLeftRadius", "borderBottomRightRadius"] as const;
    for (const c of corners) s[c] = cs[c];
    const shape = cs.getPropertyValue("corner-shape");
    if (shape) s.setProperty("corner-shape", shape);
    else s.removeProperty("corner-shape");
    // Only the card (a screen too small for a copy): the dim has no cut-out and no lift.
    scrim.toggleAttribute("data-empty", o.empty);
    scrim.toggleAttribute("data-redrawn-top", o.previewed && o.moved);
    scrim.toggleAttribute("data-capped", o.fades);
    scrim.dataset.lift = o.whole ? "scale" : "flat";
    scrim.dataset.align = o.align;
    cover.hidden = !o.previewed;
    preview.hidden = !o.previewed;
    if (o.previewed) {
      // The real bubble's whole visible part (a copy narrowed for a card beside it is not as wide).
      place(cover, { left: o.seen.left, right: o.seen.right, top: o.seen.top, bottom: Math.max(o.seen.top, o.seen.bottom) });
      place(preview, hole);
      const copy = preview.firstElementChild as HTMLElement | null;
      if (copy) {
        copy.toggleAttribute("data-cut", o.fades);
        if (o.fades) {
          copy.style.height = o.cutAt + "px";
          // Only the last line shown fades, and only part way: the words go on below.
          const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5;
          copy.style.setProperty("--menu-fade", Math.min(line, o.cutAt) + "px");
        } else {
          copy.style.removeProperty("height");
          copy.style.removeProperty("--menu-fade");
        }
      }
    }
    scrim.hidden = false;
    dialog.dataset.menuOpen = "true";
  }

  /**
   * Slides the rows before (menu above) or after (menu below) the pressed one out of the menu's way
   * with `translate`, so no neighbouring bubble, time or attachment chip peeks out from under the
   * menu (eval P2-B5). Layout, scrollTop and the pressed bubble stay put: no scroll event, no feed
   * jump, and a repaint only has to re-apply it. Edges come from offsetTop (transform-free), so a
   * running slide never skews the next measurement.
   */
  function makeRoom(row: HTMLElement, rowRect: DOMRect, placed: MenuPlacement, menuHeight: number) {
    clearRoom();
    if (placed.side === "over" || placed.side === "beside") return;
    const siblings = Array.from(feed.children).filter((el): el is HTMLElement => el instanceof HTMLElement);
    const at = siblings.indexOf(row);
    if (at < 0) return;
    const prev = siblings[at - 1];
    const next = siblings[at + 1];
    const room = menuRoom(placed.side, { top: placed.top, bottom: placed.top + menuHeight }, {
      prevBottom: prev ? rowRect.top + (prev.offsetTop + prev.offsetHeight - row.offsetTop) : undefined,
      nextTop: next ? rowRect.top + (next.offsetTop - row.offsetTop) : undefined,
    }, ROOM_GAP);
    const moved = room.before ? siblings.slice(0, at) : room.after ? siblings.slice(at + 1) : [];
    const shift = room.before ? -room.before : room.after;
    for (const el of moved) {
      el.style.translate = `0 ${shift}px`;
      el.dataset.menuRoom = "true";
    }
    roomed = moved;
  }

  function clearRoom() {
    for (const el of roomed) {
      el.style.removeProperty("translate");
      delete el.dataset.menuRoom;
    }
    roomed = [];
  }

  function emojiButton(id: string, emoji: string, attached: readonly ChatReaction[]) {
    const button = document.createElement("button");
    button.type = "button";
    button.tabIndex = -1;
    button.dataset.emoji = emoji;
    button.textContent = emoji;
    const mine = attached.some(r => r.emoji === emoji && r.by === "owner");
    button.setAttribute("aria-pressed", String(mine));
    button.setAttribute("aria-label", t(mine ? "chat.react.remove" : "chat.react.add", { emoji, who: t("chat.react.owner") }));
    button.onclick = event => {
      if (openId !== id || (event.detail && !menuPressed)) return;
      close(true);
      o.onReaction(id, emoji);
    };
    return button;
  }

  function paintPill(id: string) {
    const attached = o.reactionsFor(id);
    pill.hidden = !attached;
    if (!attached) return;
    pill.setAttribute("aria-label", t("chat.react.title"));
    const track = document.createElement("div");
    track.append(...STARTER_CHAT_REACTIONS.map(emoji => emojiButton(id, emoji, attached)));
    const more = document.createElement("button");
    more.type = "button";
    more.tabIndex = -1;
    more.textContent = "＋";
    more.setAttribute("aria-label", t("chat.react.picker"));
    more.onclick = event => {
      if (openId !== id || (event.detail && !menuPressed)) return;
      pill.hidden = true;
      menu.replaceChildren();
      menu.dataset.picker = "true";
      menu.setAttribute("role", "group");
      menu.setAttribute("aria-label", t("chat.react.picker"));
      for (const [key, emojis] of Object.entries(CHAT_EMOJI_PALETTE)) {
        const title = document.createElement("div");
        title.textContent = t("chat.react." + key);
        menu.append(title, ...emojis.map(emoji => emojiButton(id, emoji, attached)));
      }
      position();
      menu.scrollTop = 0;
      const first = items()[0]!;
      first.tabIndex = 0;
      first.focus({ preventScroll: true });
    };
    pill.replaceChildren(track, more);
  }

  function open(id: string, via: "touch" | "mouse" | "keyboard", pointer?: { x: number; y: number }) {
    const actions = o.actionsFor(id);
    if (!actions.length) return false;
    if (selectingId !== null) endSelect(false);
    if (openId !== null) close(false);
    const row = findRow(id);
    if (!row) return false;
    openId = id;
    openWidth = innerWidth;
    menuPressed = false;
    anchorPointer = via === "keyboard" ? undefined : pointer;
    menu.setAttribute("role", "menu");
    delete menu.dataset.picker;
    paintPill(id);
    menu.setAttribute("aria-label", o.menuLabel());
    menu.dataset.via = via;
    menu.replaceChildren(...actions.map((action, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chat-msg-menu-item";
      btn.setAttribute("role", "menuitem");
      btn.dataset.action = action;
      btn.setAttribute("data-testid", "chat-menu-" + action);
      btn.tabIndex = index === 0 ? 0 : -1;
      const ico = icon(action === "reply" ? "reply" : action === "copy" ? "copy" : action === "copyLink" ? "link" : "textSelect");
      const label = document.createElement("span");
      label.textContent = o.label(action);
      btn.append(ico, label);
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        // The finger that long-pressed may lift over the card that opened under it: that release is
        // not a choice. Only a press that started on the open card, or the keyboard (detail 0), is.
        if (event.detail !== 0 && !menuPressed) return;
        const target = openId;
        close(action !== "reply" && action !== "select");
        if (target !== null) o.onAction(action, target);
      });
      return btn;
    }));
    menu.inert = pill.inert = false;
    menu.hidden = false;
    overlays.open(menu, () => close(true));
    row.classList.add("is-menu-target");
    const trigger = triggerOf(row);
    trigger?.setAttribute("aria-expanded", "true");
    if (trigger) setRoving(id);
    // A menu for a row that is scrolled away (programmatic or assistive activation) would float
    // over unrelated messages: bring the bubble back into the feed first. Only the feed moves
    // (never scrollIntoView, which would also scroll the dialog and the page; SPEC §6.9).
    const bubble = row.querySelector<HTMLElement>(".thread-copy") ?? row;
    const fr = feed.getBoundingClientRect();
    const br = bubble.getBoundingClientRect();
    if (br.bottom <= fr.top + 8 || br.top >= fr.bottom - 8) {
      const top = feed.scrollTop + feedRevealDelta(
        { top: fr.top + feed.clientTop, bottom: fr.top + feed.clientTop + feed.clientHeight },
        { top: br.top, bottom: br.bottom },
      );
      const max = Math.max(0, feed.scrollHeight - feed.clientHeight);
      programmaticUntil = now() + 200;
      feed.scrollTop = Math.max(0, Math.min(max, top));
    }
    position();
    // The sheet and the feed settle after a viewport change (a keyboard showing or folding), even
    // when reduced motion skips every animation: place again whenever their size changes.
    sizeWatch?.observe(dialog);
    sizeWatch?.observe(feed);
    // Moving focus off a visible keyboard trigger must never nudge the feed under the menu.
    const keepTop = feed.scrollTop;
    menu.querySelector("button")?.focus({ preventScroll: true });
    if (feed.scrollTop !== keepTop) {
      programmaticUntil = now() + 120;
      feed.scrollTop = keepTop;
    }
    openTop = feed.scrollTop;
    return true;
  }

  function close(focusTrigger: boolean) {
    if (openId === null) return;
    const row = findRow(openId);
    openId = null;
    anchorPointer = undefined;
    clearRoom();
    menu.inert = pill.inert = true;
    menu.hidden = true;
    pill.hidden = true;
    overlays.remove(menu);
    // Keep the closing card at its measured size until its optional fade finishes.
    const cleanup = () => {
      if (openId !== null) return;
      menu.removeAttribute("data-compact");
      menu.style.removeProperty("max-height");
      menu.replaceChildren();
      pill.replaceChildren();
    };
    const fading = [...menu.getAnimations(), ...pill.getAnimations()];
    if (fading.length) void Promise.allSettled(fading.map(a => a.finished)).then(cleanup);
    else cleanup();
    scrim.hidden = true;
    cover.hidden = true;
    preview.hidden = true;
    preview.replaceChildren();
    sizeWatch?.disconnect();
    delete dialog.dataset.menuOpen;
    row?.classList.remove("is-menu-target");
    if (row) {
      delete row.dataset.menuLift;
      row.removeAttribute("data-menu-below");
    }
    const trigger = triggerOf(row);
    trigger?.setAttribute("aria-expanded", "false");
    if (focusTrigger && trigger) trigger.focus({ preventScroll: true });
  }

  function startSelect(id: string) {
    close(false);
    const row = findRow(id);
    if (!row) return;
    selectingId = id;
    row.dataset.selecting = "true";
    o.selectBar.hidden = false;
    overlays.open(o.selectBar, () => endSelect());
    if (matchMedia("(hover: hover)").matches) {
      const body = row.querySelector<HTMLElement>(".thread-copy-text") ?? row.querySelector<HTMLElement>(".thread-copy");
      if (body) window.getSelection()?.selectAllChildren(body);
    }
  }

  function endSelect(flush = true) {
    if (selectingId === null) return;
    const row = findRow(selectingId);
    selectingId = null;
    o.selectBar.hidden = true;
    overlays.remove(o.selectBar);
    if (row) {
      delete row.dataset.selecting;
      const sel = window.getSelection();
      if (sel && sel.rangeCount && row.contains(sel.anchorNode)) sel.removeAllRanges();
    }
    if (flush) o.onSelectEnd();
  }

  // ---- long press (touch / pen) ----
  feed.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse") return;
    lastTouchAt = now();
    if (press) {
      // A second finger is a pinch or a scroll, never a hold.
      cancelPress();
      return;
    }
    if (!event.isPrimary || touchExcluded(event.target)) return;
    const row = rowOf(event.target);
    if (!row || !copyOf(event.target) || row.dataset.selecting === "true") return;
    if (now() - lastScrollAt < SCROLL_QUIET_MS) return;
    const id = row.dataset.msgId!;
    const fire = () => {
      const fired = press;
      if (!fired || fired.fire !== fire) return;
      clearTimeout(fired.timer);
      press = null;
      // A poll may have repainted the feed during the hold: find the row again by id.
      const current = fired.row.isConnected ? fired.row : findRow(id);
      if (!current) return;
      if (open(id, "touch", { x: fired.x, y: fired.y })) {
        o.haptic?.();
        swallowNextClick(1200);
        heldPointer = fired.pointerId;
        const sel = window.getSelection();
        if (sel && sel.rangeCount && current.contains(sel.anchorNode)) sel.removeAllRanges();
      }
    };
    press = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, row, timer: window.setTimeout(fire, LONG_PRESS_MS), fire };
  });
  // The holding finger lifts (over a link, the card or anywhere): the click it makes is not a tap,
  // even after a hold longer than the swallow window. Never navigates a link it was held on.
  for (const type of ["pointerup", "pointercancel"] as const) {
    window.addEventListener(type, (event) => {
      if (heldPointer === null || event.pointerId !== heldPointer) return;
      heldPointer = null;
      if (type === "pointerup") {
        swallowNextClick();
        releaseArmed = true;
      }
    }, true);
  }
  // A platform that sends no click after a long press (Android) leaves that swallow armed: the next
  // press is a new tap (a link tapped right after closing the menu still opens).
  window.addEventListener("pointerdown", () => {
    if (!releaseArmed) return;
    releaseArmed = false;
    swallowUntil = 0;
  }, true);
  // The mouse press a browser makes of that release would take the focus out of the open menu.
  feed.addEventListener("mousedown", (event) => { if (openId !== null) event.preventDefault(); });
  // A held link or image is never dragged out of the bubble (Android starts a drag on a long press).
  feed.addEventListener("dragstart", (event) => {
    if ((press || heldPointer !== null) && copyOf(event.target)) event.preventDefault();
  });
  feed.addEventListener("pointermove", (event) => {
    if (!press || event.pointerId !== press.pointerId) return;
    if (classifyLongPressMove(press, { x: event.clientX, y: event.clientY }) === "cancel") cancelPress();
  });
  for (const type of ["pointerup", "pointercancel"] as const) {
    feed.addEventListener(type, (event) => {
      if (press && event.pointerId === press.pointerId) cancelPress();
    });
  }
  feed.addEventListener("scroll", () => {
    if (now() < programmaticUntil) return;
    if (openId !== null && Math.abs(feed.scrollTop - openTop) < 1) return;
    lastScrollAt = now();
    cancelPress();
    if (openId !== null) close(false);
  }, { passive: true });

  // ---- right click and touch-derived contextmenu ----
  feed.addEventListener("contextmenu", (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest(".thread-actions-trigger")) {
      event.preventDefault();
      return;
    }
    const row = rowOf(target);
    const copy = copyOf(target);
    if (!row || !copy || row.dataset.selecting === "true") return;
    const pointerType = (event as PointerEvent).pointerType;
    const touchish = pointerType === "touch" || pointerType === "pen" || (!pointerType && now() - lastTouchAt < 1500);
    if (touchish) {
      if (touchExcluded(target)) return;
      // The platform's own long-press menu (a link's "copy link" included) or selection must not
      // appear over ours; when it comes before our timer, the hold opens the menu now.
      event.preventDefault();
      if (press && press.row.contains(target as Node)) press.fire();
      return;
    }
    if (excluded(target)) return;
    if (event.shiftKey) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount && sel.getRangeAt(0).intersectsNode(copy)) return;
    if (open(row.dataset.msgId!, "mouse", { x: event.clientX, y: event.clientY })) event.preventDefault();
  });

  // ---- outside press, Escape, Android back ----
  dialog.addEventListener("pointerdown", (event) => {
    // Focus still moves into an opened menu, but its ring waits for the keyboard (65-chat-quote.css).
    dialog.toggleAttribute("data-pointer-input", true);
    dismissedEvent = null;
    const target = event.target;
    if (openId !== null && !inMenu(target)) {
      dismissedEvent = event;
      close(false);
      swallowNextClick();
    }
    if (selectingId !== null) {
      const row = findRow(selectingId);
      const inside = target instanceof Node && ((row && row.contains(target)) || o.selectBar.contains(target));
      if (!inside) {
        dismissedEvent = event;
        endSelect();
      }
    }
  }, true);
  dialog.addEventListener("keydown", (event) => {
    dialog.removeAttribute("data-pointer-input");
    if (event.key !== "Escape" || event.isComposing) return;
    if (openId !== null) {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (selectingId !== null) {
      event.preventDefault();
      event.stopPropagation();
      endSelect();
    }
  }, true);
  dialog.addEventListener("cancel", (event) => {
    if (openId !== null) {
      event.preventDefault();
      close(true);
    } else if (selectingId !== null) {
      event.preventDefault();
      endSelect();
    }
  });
  dialog.addEventListener("close", () => {
    close(false);
    endSelect(false);
    cancelPress();
  });
  const onResize = () => {
    if (openId === null) return;
    // A keyboard folding away (height only) keeps the menu; a width change re-flows the feed.
    if (innerWidth !== openWidth) {
      close(false);
      return;
    }
    position();
    // The sheet may still be settling into the new height (its transition runs even when reduced
    // motion shortens it to nothing): place once more when layout has caught up.
    const id = openId;
    requestAnimationFrame(() => requestAnimationFrame(() => { if (openId === id) position(); }));
  };
  window.addEventListener("resize", onResize);
  window.visualViewport?.addEventListener("resize", onResize);
  for (const el of [menu, pill]) el.addEventListener("pointerdown", () => { menuPressed = true; });

  // ---- menu keyboard ----
  for (const el of [menu, pill]) el.addEventListener("keydown", (event) => {
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % list.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + list.length) % list.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = list.length - 1;
    else if (event.key === "Tab") {
      event.preventDefault();
      close(true);
      return;
    }
    if (next < 0) return;
    event.preventDefault();
    list.forEach((b, i) => { b.tabIndex = i === next ? 0 : -1; });
    list[next]!.focus();
  });

  // ---- per-row trigger (keyboard, switch access, TalkBack) ----
  feed.addEventListener("keydown", (event) => {
    const trigger = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(".thread-actions-trigger") : null;
    if (!trigger) return;
    const all = triggers();
    const index = all.indexOf(trigger);
    let next = -1;
    if (event.key === "ArrowDown") next = Math.min(all.length - 1, index + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, index - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = all.length - 1;
    else if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      event.preventDefault();
      open(trigger.dataset.msgId!, "keyboard");
      return;
    }
    if (next < 0) return;
    event.preventDefault();
    const target = all[next]!;
    setRoving(target.dataset.msgId ?? null);
    target.focus();
  });
  feed.addEventListener("focusin", (event) => {
    const trigger = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(".thread-actions-trigger") : null;
    if (trigger && trigger.dataset.msgId !== rovingId) setRoving(trigger.dataset.msgId ?? null);
  });
  o.selectDone.addEventListener("click", () => endSelect());

  return {
    isOpen: () => openId !== null,
    isSelecting: () => selectingId !== null,
    wasDismissedBy: (event?: Event) => Boolean(event && dismissedEvent === event),
    cancelPress: () => cancelPress(),
    openFor: (id: string, via: "touch" | "mouse" | "keyboard" = "keyboard") => open(id, via),
    close: (focusTrigger = false) => close(focusTrigger),
    startSelect,
    endSelect: (flush = true) => endSelect(flush),
    /** Adds the visually hidden keyboard trigger to a freshly painted row. */
    decorate(row: HTMLElement, id: string) {
      if (!o.actionsFor(id).length) return;
      const trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = "thread-actions-trigger";
      trigger.dataset.msgId = id;
      trigger.tabIndex = -1;
      trigger.setAttribute("aria-haspopup", "menu");
      trigger.setAttribute("aria-controls", menu.id);
      trigger.setAttribute("aria-expanded", "false");
      trigger.setAttribute("aria-label", o.triggerLabel(id));
      trigger.setAttribute("data-testid", "thread-actions-trigger");
      trigger.append(icon("list"));
      trigger.addEventListener("click", (event) => {
        event.preventDefault();
        if (openId === id) close(true);
        else open(id, event.detail === 0 ? "keyboard" : "mouse");
      });
      (row.querySelector(".thread-meta") ?? row).append(trigger);
    },
    /** Re-binds roving focus, the open menu and selection mode after the feed was repainted. */
    afterPaint() {
      programmaticUntil = now() + 120;
      setRoving(rovingId);
      if (openId !== null) {
        const row = findRow(openId);
        if (!row || !o.actionsFor(openId).length || ((!pill.hidden || menu.dataset.picker) && !o.reactionsFor(openId))) close(false);
        else {
          row.classList.add("is-menu-target");
          triggerOf(row)?.setAttribute("aria-expanded", "true");
          position();
        }
      }
    },
  };
}

export type MessageMenu = ReturnType<typeof createMessageMenu>;
