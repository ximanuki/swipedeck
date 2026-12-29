// Row by row redraw of the chat feed (#568). A message whose rendered values did not change keeps the
// very same element, so a poll or one new reply leaves the reader's text selection, focus, open folds,
// sideways scroll and loaded images alone, and costs one bubble instead of a hundred.
import { disconnectHorizontalEdgeFades } from "./scroll-edge-fade";

export interface FeedRow {
  /** Message id. Two rows never share one element, even when their words are the same. */
  id: string;
  /** Body and metadata. Badges alone leave the text, selection and focus in place. */
  key: string;
  build: () => HTMLElement;
  badges?: { key: string; paint: (row: HTMLElement) => void };
}

/** The key each painted row was built from. Leaves with the element, so a cleared feed starts over. */
const paintedKeys = new WeakMap<Element, string>();

const badgeKeys = new WeakMap<Element, string>();

const isRow = (el: Element): el is HTMLElement => !!(el as HTMLElement).dataset?.msgId;

/**
 * Carries over what the reader changed inside a bubble that had to be built again: each fold's open
 * state and how far each table or code block was scrolled sideways, by position.
 */
function carryView(from: HTMLElement, to: HTMLElement): () => void {
  const open = Array.from(from.querySelectorAll("details"), (d) => d.open);
  const scroll = Array.from(from.querySelectorAll<HTMLElement>(".md-scroll"), (el) => el.scrollLeft);
  return () => {
    Array.from(to.querySelectorAll("details")).forEach((d, i) => {
      const was = open[i];
      if (was !== undefined && d.open !== was) d.open = was;
    });
    Array.from(to.querySelectorAll<HTMLElement>(".md-scroll")).forEach((el, i) => {
      const left = scroll[i];
      if (!left) return;
      el.scrollLeft = left;
      // The frame's edge fade follows the restored offset.
      el.dispatchEvent(new Event("scroll"));
    });
  };
}

/** Makes `feed` show exactly `plan`, in order, touching only the rows that differ. */
export function patchFeed(feed: HTMLElement, plan: ReadonlyArray<HTMLElement | FeedRow>): void {
  const before = new Map<string, HTMLElement>();
  for (const el of Array.from(feed.children)) {
    if (isRow(el) && !before.has(el.dataset.msgId!)) before.set(el.dataset.msgId!, el);
  }
  // Run once the new rows are in the feed: an element outside it has nothing to scroll.
  const carried: Array<() => void> = [];
  const next = plan.map((item) => {
    if (!("build" in item)) return item;
    const old = before.get(item.id);
    before.delete(item.id);
    const row = old && paintedKeys.get(old) === item.key ? old : item.build();
    if (row !== old) {
      paintedKeys.set(row, item.key);
      if (old) carried.push(carryView(old, row));
    }
    if (item.badges && badgeKeys.get(row) !== item.badges.key) {
      item.badges.paint(row);
      badgeKeys.set(row, item.badges.key);
    }
    return row;
  });
  const keep = new Set<Element>(next);
  for (const el of Array.from(feed.childNodes)) {
    if (keep.has(el as Element)) continue;
    disconnectHorizontalEdgeFades(el as HTMLElement);
    feed.removeChild(el);
  }
  // Rows already in their place are never moved: taking an element out, even for a moment, drops
  // its selection and focus.
  let at: ChildNode | null = feed.firstChild;
  for (const el of next) {
    if (el === at) at = at.nextSibling;
    else feed.insertBefore(el, at);
  }
  for (const restore of carried) restore();
}

/**
 * Remembers which message is at the top of the view. The returned function puts it back at the same
 * height after a redraw (a row above it may have left or grown). It says false when no message can
 * serve as the mark, and the scroll offset itself is to be kept.
 */
export function holdReadingPlace(feed: HTMLElement): () => boolean {
  const box = feed.getBoundingClientRect();
  const seen: Array<{ id: string; offset: number }> = [];
  for (const el of Array.from(feed.children)) {
    const r = el.getBoundingClientRect();
    if (r.top >= box.bottom) break;
    if (r.bottom <= box.top) continue;
    if (isRow(el)) seen.push({ id: el.dataset.msgId!, offset: r.top - box.top });
    // The latest-reply block heads the view: it grows downwards, away from what is being read.
    else if (!seen.length) break;
  }
  return () => {
    const now = new Map(Array.from(feed.children).filter(isRow).map((el) => [el.dataset.msgId!, el]));
    for (const { id, offset } of seen) {
      const row = now.get(id);
      if (!row) continue;
      const moved = row.getBoundingClientRect().top - feed.getBoundingClientRect().top - offset;
      // Writing the same offset back would stop a scroll that is still gliding.
      if (Math.abs(moved) >= 0.5) feed.scrollTop += moved;
      return true;
    }
    return false;
  };
}
