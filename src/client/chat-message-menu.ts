// Message menu for the agent chat feed (#414): long press (touch / pen), right click (mouse),
// and a keyboard trigger per row. Also owns the "select text" mode that hands selection back to
// the platform. DOM is built with createElement / textContent only; message ids never enter a
// CSS selector string.
import { icon } from "./icons";

export type MenuAction = "reply" | "copy" | "select";
export interface MenuRect { left: number; top: number; right: number; bottom: number }
export interface MenuPlacement { left: number; top: number; side: "above" | "below" | "over" }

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
/** A preview shorter than this many lines is no preview: the bubble is shown where it is instead. */
const PREVIEW_MIN_LINES = 2;
/** A preview keeps about the bubble's own side margin (16-18px) to the header and the composer. */
const PREVIEW_INSET_MIN = 16;
const PREVIEW_INSET_MAX = 18;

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

/**
 * Pure (#414 R9): the first height at or under `y` that no line crosses, in the middle of the gap
 * after the line `y` falls on (a card edge put there never splits a line's words). `y` itself when it
 * already lies between lines.
 */
export function lineGapFrom(lines: Array<{ top: number; bottom: number }>, y: number): number {
  const rows = lineRows(lines);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (r.bottom <= y || r.top >= y) continue;
    const next = rows[i + 1];
    return next ? (r.bottom + next.top) / 2 : r.bottom;
  }
  return y;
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

export interface MessageMenuOptions {
  dialog: HTMLDialogElement;
  feed: HTMLElement;
  selectBar: HTMLElement;
  selectDone: HTMLButtonElement;
  label: (action: MenuAction) => string;
  menuLabel: () => string;
  actionsFor: (id: string) => MenuAction[];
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
}

const rowOf = (node: EventTarget | null): HTMLElement | null =>
  node instanceof Element ? node.closest<HTMLElement>(".thread-line[data-msg-id]") : null;
const copyOf = (node: EventTarget | null): HTMLElement | null =>
  node instanceof Element ? node.closest<HTMLElement>(".thread-copy") : null;
const excluded = (node: EventTarget | null) => node instanceof Element && !!node.closest(PRESS_EXCLUDED);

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
  dialog.append(cover, scrim, preview, menu);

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
  let swallowUntil = 0;
  let rovingId: string | null = null;
  let selectingId: string | null = null;
  /** Feed children slid out of the open menu's way (see makeRoom). */
  let roomed: HTMLElement[] = [];

  const rows = () => Array.from(feed.querySelectorAll<HTMLElement>(".thread-line[data-msg-id]"));
  const findRow = (id: string | null) => (id === null ? null : rows().find((r) => r.dataset.msgId === id) ?? null);
  const triggerOf = (row: HTMLElement | null) => row?.querySelector<HTMLButtonElement>(".thread-actions-trigger") ?? null;
  const triggers = () => Array.from(feed.querySelectorAll<HTMLButtonElement>(".thread-actions-trigger"));
  const items = () => Array.from(menu.querySelectorAll<HTMLButtonElement>("[role=menuitem]"));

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
    if (event.target instanceof Node && menu.contains(event.target)) return;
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
    const whole = b.top >= view.top - 0.5 && b.bottom <= view.bottom + 0.5 && height <= cap + 0.5;
    let hole: MenuRect = { ...b };
    let cutAt = 0;
    // The edge the eye sees: the lift rim (dark themes draw a 1px outline outside the bubble).
    const rim = parseFloat(getComputedStyle(dialog).getPropertyValue("--menu-rim")) || 0;
    let inPlace = false;
    if (!whole) {
      const bcs = getComputedStyle(bubble);
      const px = (v: string) => parseFloat(v) || 0;
      const padTop = px(bcs.paddingTop) + px(bcs.borderTopWidth);
      const padBottom = px(bcs.paddingBottom) + px(bcs.borderBottomWidth);
      const lineHeight = px(bcs.lineHeight) || px(bcs.fontSize) * 1.5;
      // The same margin above and below as the bubble keeps at its side of the feed.
      const side = align === "start" ? b.left - feedRect.left - feed.clientLeft : feedRect.right - feed.clientLeft - b.right;
      const inset = Math.max(PREVIEW_INSET_MIN, Math.min(PREVIEW_INSET_MAX, side));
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
      const minTop = view.top + inset;
      const maxBottom = below - inset;
      // The room the box may take: the feed minus both margins, the card and its gap (rims included).
      const room = Math.max(0, maxBottom - minTop - size.height - MENU_GAP - 2 * rim);
      if (room < padTop + padBottom + PREVIEW_MIN_LINES * lineHeight) {
        // No room for even two lines beside the card (a phone on its side): no preview, the bubble
        // is shown where it is and the card goes where it fits.
        inPlace = true;
        hole = { left: b.left, right: b.right, top: Math.max(b.top, view.top), bottom: Math.max(Math.max(b.top, view.top), Math.min(b.bottom, view.bottom)) };
      } else {
        // The copy is laid out first, then cut on its own lines: Markdown blocks, quote frames and
        // right-to-left text sit exactly as they do in the copy, so the cut never crosses a line.
        const copy = buildPreview(bubble, bcs, b);
        const c0 = copy.getBoundingClientRect();
        const lines = textLines(copy).map((r) => ({ top: r.top - c0.top, bottom: r.bottom - c0.top }));
        const natural = copy.offsetHeight;
        let boxHeight = natural + padTop + padBottom;
        if (boxHeight > room + 0.5) {
          const lead = lines.length ? Math.max(0, Math.min(...lines.map((l) => l.top))) : 0;
          const cut = lineAlignedBottom(lines, Math.max(0, room - padTop - padBottom), lead);
          if (cut === null) {
            inPlace = true;
          } else {
            cutAt = Math.max(0, cut);
            boxHeight = cutAt + padTop + padBottom;
          }
        }
        if (inPlace) {
          hole = { left: b.left, right: b.right, top: Math.max(b.top, view.top), bottom: Math.max(Math.max(b.top, view.top), Math.min(b.bottom, view.bottom)) };
        } else {
          // A copy that fits stays near its own place when the card still fits beside it. A cut one
          // (or one with no room for the card where it is) and its card form one group, centred
          // between the two margins so neither the header nor the composer side is left empty.
          const own = Math.max(minTop + rim, Math.min(b.top, maxBottom - rim - boxHeight));
          const need = MENU_GAP + size.height + rim;
          const fitsOwn = maxBottom - (own + boxHeight + rim) >= need || own - rim - minTop >= need;
          const top = cutAt > 0 || !fitsOwn
            ? minTop + rim + Math.max(0, (maxBottom - minTop) - (boxHeight + 2 * rim + MENU_GAP + size.height)) / 2
            : own;
          hole = { left: b.left, right: b.right, top, bottom: top + boxHeight };
        }
      }
    }
    if (whole || inPlace) {
      preview.hidden = true;
      preview.replaceChildren();
    }
    const fades = cutAt > 0;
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
    const placed = placeMenu({
      bubble: seen,
      bounds,
      menu: { width: size.width, height: size.height },
      align,
      pointer: anchorPointer,
      gap: MENU_GAP,
      belowFrom: whole ? Math.min(contentBottom, view.bottom) : seen.bottom,
    });
    // Shown where it is (no room for a copy): the card goes beside the bubble when the sheet has the
    // width; else it lies on the bubble's lower part but never on the header, its top edge between
    // two lines, so no line is split across it.
    const lines = inPlace ? textLines(bubble) : [];
    if (inPlace && placed.side === "over") {
      const room = (from: number, to: number) => to - from >= size.width + MENU_GAP + 8;
      const besideRight = room(hole.right + rim, bounds.right);
      const besideLeft = room(bounds.left, hole.left - rim);
      const maxTop = bounds.bottom - 8 - size.height;
      if (besideRight || besideLeft) {
        placed.left = besideRight ? hole.right + rim + MENU_GAP : hole.left - rim - MENU_GAP - size.width;
        placed.top = Math.round(Math.max(view.top, Math.min(hole.top, maxTop)));
      } else {
        const want = Math.max(view.top, hole.bottom + rim - size.height);
        placed.top = Math.round(Math.max(view.top, Math.min(lineGapFrom(lines, want), maxTop)));
      }
    }
    const dx = d.left + dialog.clientLeft;
    const dy = d.top + dialog.clientTop;
    menu.style.left = placed.left - dx + "px";
    menu.style.top = placed.top - dy + "px";
    menu.dataset.side = placed.side;
    menu.dataset.align = align;
    // A card that still lies on the brought-forward bubble gets more contrast and a deeper shadow.
    const overlaps = placed.top < hole.bottom && placed.top + size.height > hole.top &&
      placed.left < hole.right && placed.left + size.width > hole.left;
    menu.toggleAttribute("data-overlap", overlaps);
    // Only a bubble shown whole is scaled up (from its outer edge, so it stays flush with the card);
    // a redrawn or faded one keeps its place and gets the shadow only.
    row.dataset.menuLift = whole ? "scale" : "flat";
    // The row's time line would sit between a card below and the bubble: it steps aside while open.
    row.toggleAttribute("data-menu-below", placed.side === "below" && (whole || inPlace));
    // Shown where it is but cut by the feed: the cut-out keeps the bubble's own corners, run past the
    // cut by up to one corner radius and dimmed there again, so the eye sees exactly the bubble as the
    // feed clips it. The line at a cut edge fades part way, as on a cut copy.
    const radius = (k: "borderTopLeftRadius" | "borderTopRightRadius" | "borderBottomLeftRadius" | "borderBottomRightRadius") => parseFloat(getComputedStyle(bubble)[k]) || 0;
    const cutTop = inPlace && b.top < view.top - 0.5;
    const cutBottom = inPlace && b.bottom > view.bottom + 0.5;
    const box = !inPlace ? hole : {
      ...hole,
      top: cutTop ? Math.max(b.top, hole.top - Math.max(radius("borderTopLeftRadius"), radius("borderTopRightRadius"))) : hole.top,
      bottom: cutBottom ? Math.min(b.bottom, hole.bottom + Math.max(radius("borderBottomLeftRadius"), radius("borderBottomRightRadius"))) : hole.bottom,
    };
    const edges = {
      box, bandTop: hole.top - box.top, bandBottom: box.bottom - hole.bottom,
      fadeTop: inPlace && lines.some((l) => l.top < hole.top - 0.5), fadeBottom: inPlace && lines.some((l) => l.bottom > hole.bottom + 0.5),
    };
    spotlight(bubble, { hole, align, whole, previewed: !whole && !inPlace, edges, cutAt, fades, seen: { top: Math.max(b.top, view.top), bottom: Math.min(b.bottom, view.bottom) }, moved: Math.abs(hole.top - b.top) > 0.5 }, dx, dy);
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
  function spotlight(bubble: HTMLElement, o: { hole: MenuRect; align: "start" | "end"; whole: boolean; previewed: boolean;
    edges: { box: MenuRect; bandTop: number; bandBottom: number; fadeTop: boolean; fadeBottom: boolean }; cutAt: number; fades: boolean; seen: { top: number; bottom: number }; moved: boolean }, dx: number, dy: number) {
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
    const banded = o.edges.bandTop > 0 || o.edges.bandBottom > 0;
    scrim.toggleAttribute("data-cut-edge", banded);
    if (banded) {
      place(scrim, o.edges.box);
      s.setProperty("--menu-band-top", o.edges.bandTop + "px");
      s.setProperty("--menu-band-bottom", o.edges.bandBottom + "px");
    } else {
      s.removeProperty("--menu-band-top");
      s.removeProperty("--menu-band-bottom");
    }
    scrim.toggleAttribute("data-redrawn-top", o.previewed && o.moved);
    scrim.toggleAttribute("data-capped", o.fades);
    scrim.dataset.lift = o.whole ? "scale" : "flat";
    scrim.dataset.align = o.align;
    const fadeEdge = o.edges.fadeTop || o.edges.fadeBottom;
    cover.hidden = !o.previewed && !fadeEdge;
    preview.hidden = !o.previewed;
    cover.toggleAttribute("data-fade", !o.previewed && fadeEdge);
    cover.style.removeProperty("mask-image");
    cover.style.removeProperty("-webkit-mask-image");
    if (!o.previewed && fadeEdge) {
      // The bubble's own fill laid over its cut edge, 70% at the edge: the line there reads at 30%,
      // as on a cut copy, while the fill itself stays as it is.
      place(cover, hole);
      cover.style.setProperty("--menu-bubble-bg", cs.backgroundColor);
      const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5;
      const f = Math.min(line, (hole.bottom - hole.top) / 3);
      const mask = `linear-gradient(to bottom, ${o.edges.fadeTop ? `rgb(0 0 0 / 70%) 0px, transparent ${f}px` : "transparent 0px"}, ${o.edges.fadeBottom ? `transparent calc(100% - ${f}px), rgb(0 0 0 / 70%) 100%` : "transparent 100%"})`;
      cover.style.setProperty("mask-image", mask);
      cover.style.setProperty("-webkit-mask-image", mask);
    }
    if (o.previewed) {
      place(cover, { left: hole.left, right: hole.right, top: o.seen.top, bottom: Math.max(o.seen.top, o.seen.bottom) });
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
    if (placed.side === "over") return;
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
      const ico = icon(action === "reply" ? "reply" : action === "copy" ? "copy" : "textSelect");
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
    menu.hidden = false;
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
    items()[0]?.focus({ preventScroll: true });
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
    menu.hidden = true;
    scrim.hidden = true;
    cover.hidden = true;
    preview.hidden = true;
    preview.replaceChildren();
    sizeWatch?.disconnect();
    delete dialog.dataset.menuOpen;
    menu.replaceChildren();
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
    if (!event.isPrimary || excluded(event.target)) return;
    const row = rowOf(event.target);
    if (!row || !copyOf(event.target) || row.dataset.selecting === "true") return;
    if (now() - lastScrollAt < SCROLL_QUIET_MS) return;
    const id = row.dataset.msgId!;
    press = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      row,
      timer: window.setTimeout(() => {
        const fired = press;
        press = null;
        // A poll may have repainted the feed during the hold: find the row again by id.
        const current = fired && (fired.row.isConnected ? fired.row : findRow(id));
        if (!fired || !current) return;
        if (open(id, "touch", { x: fired.x, y: fired.y })) {
          o.haptic?.();
          swallowNextClick(1200);
          const sel = window.getSelection();
          if (sel && sel.rangeCount && current.contains(sel.anchorNode)) sel.removeAllRanges();
        }
      }, LONG_PRESS_MS),
    };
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
    if (!row || !copy || row.dataset.selecting === "true" || excluded(target)) return;
    const pointerType = (event as PointerEvent).pointerType;
    const touchish = pointerType === "touch" || pointerType === "pen" || (!pointerType && now() - lastTouchAt < 1500);
    if (touchish) {
      // The platform's own long-press menu or selection must not appear over ours.
      event.preventDefault();
      return;
    }
    if (event.shiftKey) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount && sel.getRangeAt(0).intersectsNode(copy)) return;
    if (open(row.dataset.msgId!, "mouse", { x: event.clientX, y: event.clientY })) event.preventDefault();
  });

  // ---- outside press, Escape, Android back ----
  dialog.addEventListener("pointerdown", (event) => {
    const target = event.target;
    if (openId !== null && !(target instanceof Node && menu.contains(target))) {
      close(false);
      swallowNextClick();
    }
    if (selectingId !== null) {
      const row = findRow(selectingId);
      const inside = target instanceof Node && ((row && row.contains(target)) || o.selectBar.contains(target));
      if (!inside) endSelect();
    }
  }, true);
  dialog.addEventListener("keydown", (event) => {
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
  menu.addEventListener("pointerdown", () => { menuPressed = true; });

  // ---- menu keyboard ----
  menu.addEventListener("keydown", (event) => {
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
        if (!row || !o.actionsFor(openId).length) close(false);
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
