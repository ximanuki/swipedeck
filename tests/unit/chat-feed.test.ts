// #568: the chat feed keeps the element of every message that did not change.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { installMiniDom, MiniEvent, type InstalledDom } from "./helpers/mini-dom";
import type { FeedRow } from "../../src/client/chat-feed";

let dom: InstalledDom;
let feedApi: typeof import("../../src/client/chat-feed");
beforeAll(async () => {
  dom = installMiniDom({ language: "ja-JP" });
  feedApi = await import("../../src/client/chat-feed");
});
afterAll(() => dom.restore());

let feed: HTMLElement;
let built: string[];
beforeEach(() => {
  feed = document.createElement("div");
  built = [];
});

const row = (id: string, words: string, inner?: (el: HTMLElement) => void): FeedRow => ({
  id,
  key: words,
  build: () => {
    built.push(id);
    const el = document.createElement("div");
    el.dataset.msgId = id;
    el.textContent = words;
    inner?.(el);
    return el;
  },
});
const plain = (words: string) => {
  const el = document.createElement("div");
  el.textContent = words;
  return el;
};
const words = () => Array.from(feed.children, (el) => el.textContent);
const patch = (...plan: Array<HTMLElement | FeedRow>) => feedApi.patchFeed(feed, plan);

describe("chat feed rows (#568)", () => {
  test("a new message builds one row; the others keep their element", () => {
    patch(row("a", "A"), row("b", "B"));
    const before = Array.from(feed.children);
    built = [];
    patch(row("a", "A"), row("b", "B"), row("c", "C"));
    expect(built).toEqual(["c"]);
    expect(Array.from(feed.children).slice(0, 2)).toEqual(before);
    expect(feed.children[0]).toBe(before[0]!);
    expect(feed.children[1]).toBe(before[1]!);
    expect(words()).toEqual(["A", "B", "C"]);
  });

  test("a new reaction only patches its badge group, retaining both message bodies", () => {
    const painted: string[] = [];
    const withBadge = (id: string, key: string) => ({
      ...row(id, id), badges: { key, paint: () => { painted.push(id); } },
    });
    patch(withBadge("a", ""), withBadge("b", ""));
    const original = feed.firstChild;
    painted.length = built.length = 0;
    patch(withBadge("a", "👍"), withBadge("b", ""));
    expect(painted).toEqual(["a"]);
    expect(built).toEqual([]);
    expect(feed.firstChild).toBe(original);
  });

  test("a row in its place is never taken out, even for a moment", () => {
    patch(row("a", "A"), row("b", "B"), row("c", "C"));
    const moved: string[] = [];
    const insert = feed.insertBefore.bind(feed);
    const remove = feed.removeChild.bind(feed);
    feed.insertBefore = ((n: HTMLElement, at: Node | null) => (moved.push("+" + n.textContent), insert(n, at))) as typeof feed.insertBefore;
    feed.removeChild = ((n: HTMLElement) => (moved.push("-" + n.textContent), remove(n))) as typeof feed.removeChild;
    // The oldest leaves the list, one arrives, and the divider is drawn anew.
    patch(row("b", "B"), plain("新着"), row("c", "C"), row("d", "D"));
    expect(moved).toEqual(["-A", "+新着", "+D"]);
    expect(words()).toEqual(["B", "新着", "C", "D"]);
  });

  test("two messages with the same words stay two rows, each with its own element", () => {
    patch(row("a", "はい"), row("b", "はい"));
    const [a, b] = Array.from(feed.children);
    expect(a).not.toBe(b!);
    patch(row("b", "はい"));
    expect(Array.from(feed.children)).toHaveLength(1);
    expect(feed.children[0]).toBe(b!);
    // A repeated id (a broken list) still shows both, never the same element twice.
    patch(row("b", "はい"), row("b", "はい"));
    expect(words()).toEqual(["はい", "はい"]);
  });

  test("changed, removed and reordered messages leave no old row behind", () => {
    patch(row("a", "A"), row("b", "B"), row("c", "C"));
    const c = feed.children[2]!;
    built = [];
    patch(row("c", "C"), row("a", "A 受け取り済み"));
    expect(words()).toEqual(["C", "A 受け取り済み"]);
    expect(built).toEqual(["a"]);
    expect(feed.children[0]).toBe(c);
  });

  test("a cleared feed starts over, and rows without a message never survive", () => {
    patch(plain("最近"), row("a", "A"));
    const [recent, a] = Array.from(feed.children);
    patch(plain("最近"), row("a", "A"));
    expect(feed.children[0]).not.toBe(recent!);
    expect(feed.children[1]).toBe(a!);
    feed.replaceChildren();
    built = [];
    patch(row("a", "A"));
    expect(built).toEqual(["a"]);
  });

  test("a row that had to be built again keeps its open folds and sideways scroll", () => {
    const inner = (el: HTMLElement) => {
      const fold = document.createElement("details");
      const table = document.createElement("div");
      table.className = "md-scroll";
      el.append(fold, table);
    };
    patch(row("a", "A", inner));
    feed.querySelector("details")!.open = true;
    feed.querySelector<HTMLElement>(".md-scroll")!.scrollLeft = 40;
    const RealEvent = globalThis.Event;
    globalThis.Event = MiniEvent as unknown as typeof Event;
    try {
      patch(row("a", "A2", inner));
    } finally {
      globalThis.Event = RealEvent;
    }
    expect(built).toEqual(["a", "a"]);
    expect(feed.querySelector("details")!.open).toBe(true);
    expect(feed.querySelector<HTMLElement>(".md-scroll")!.scrollLeft).toBe(40);
  });
});

describe("reading place (#568)", () => {
  /** Lays the feed's children out from `heights`, in a view of 100px. */
  const lay = (heights: Record<string, number>) => {
    feed.getBoundingClientRect = () => ({ top: 0, bottom: 100 }) as DOMRect;
    for (const el of Array.from(feed.children) as HTMLElement[]) {
      el.getBoundingClientRect = () => {
        let top = -feed.scrollTop;
        for (const other of Array.from(feed.children)) {
          if (other === el) break;
          top += heights[other.textContent!]!;
        }
        return { top, bottom: top + heights[el.textContent!]! } as DOMRect;
      };
    }
  };

  test("the message being read stays put when a row above it leaves or grows", () => {
    patch(row("a", "A"), row("b", "B"), row("c", "C"), row("d", "D"));
    const heights: Record<string, number> = { A: 60, B: 80, C: 200, D: 50, B2: 95 };
    lay(heights);
    feed.scrollTop = 150; // C, 10px in
    const hold = feedApi.holdReadingPlace(feed);
    patch(row("b", "B2"), row("c", "C"), row("d", "D"));
    lay(heights);
    expect(hold()).toBe(true);
    expect(feed.scrollTop).toBe(105); // B2 (95) + 10
  });

  test("nothing is written when nothing moved, so a gliding scroll goes on", () => {
    patch(row("a", "A"), row("b", "B"));
    lay({ A: 300, B: 50, C: 50 });
    let top = 120;
    let writes = 0;
    Object.defineProperty(feed, "scrollTop", { get: () => top, set: (v: number) => { writes++; top = v; } });
    const hold = feedApi.holdReadingPlace(feed);
    patch(row("a", "A"), row("b", "B"), row("c", "C"));
    lay({ A: 300, B: 50, C: 50 });
    expect(hold()).toBe(true);
    expect(writes).toBe(0);
  });

  test("with the latest reply heading the view, the scroll offset itself is kept", () => {
    patch(plain("最近"), row("a", "A"));
    lay({ 最近: 40, A: 300 });
    expect(feedApi.holdReadingPlace(feed)()).toBe(false);
  });
});
