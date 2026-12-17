// Unit tests for #agentDialog horizontal swipe switching (Item #446):
// feed bot swipe rules, destination bar session swipe rules, edge guards,
// direction locks, rubber-band damping, horizontal scroll-room protection,
// snapshot ordering, and CSS/i18n hygiene invariants.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatChannel } from "../../src/shared/agent-chat";
import {
  classifyHorizontalSwipe,
  dampedDragOffset,
  DEST_CANCEL_Y_PX,
  DEST_COMMIT_PX,
  DEST_DRAG_MAX_PX,
  DEST_LOCK_RATIO,
  DEST_LOCK_X_PX,
  DEST_RUBBER_MAX_PX,
  FEED_CANCEL_Y_PX,
  FEED_COMMIT_PX,
  FEED_DRAG_MAX_PX,
  FEED_EDGE_GUARD_PX,
  FEED_FLICK_MIN_PX,
  FEED_LOCK_RATIO,
  FEED_LOCK_X_PX,
  FEED_RUBBER_MAX_PX,
  hasHorizontalScrollRoom,
  isEdgeGuarded,
  recentHorizontalVelocity,
  resolveOpenSessionOrder,
  resolveSwipeNeighbor,
  shouldCommitDestSwipe,
  shouldCommitFeedSwipe,
  snapshotAgentOrder,
} from "../../src/client/chat-swipe-model";
import { buildSessionSwitcherModel } from "../../src/client/session-switcher-model";
import { ROOT } from "./helpers/client-source";

const FEED_LOCK = {
  lockX: FEED_LOCK_X_PX,
  lockRatio: FEED_LOCK_RATIO,
  cancelY: FEED_CANCEL_Y_PX,
};

const DEST_LOCK = {
  lockX: DEST_LOCK_X_PX,
  lockRatio: DEST_LOCK_RATIO,
  cancelY: DEST_CANCEL_Y_PX,
};

describe("isEdgeGuarded (Android system back protection)", () => {
  test("ignores touches within 28px of left or right viewport edge", () => {
    expect(FEED_EDGE_GUARD_PX).toBe(28);
    expect(isEdgeGuarded(0, 412)).toBe(true);
    expect(isEdgeGuarded(27.9, 412)).toBe(true);
    expect(isEdgeGuarded(28, 412)).toBe(false);
    expect(isEdgeGuarded(206, 412)).toBe(false);
    expect(isEdgeGuarded(384, 412)).toBe(false);
    expect(isEdgeGuarded(384.1, 412)).toBe(true);
    expect(isEdgeGuarded(412, 412)).toBe(true);
  });

  test("treats non-positive or non-finite viewport dimensions as guarded", () => {
    expect(isEdgeGuarded(100, 0)).toBe(true);
    expect(isEdgeGuarded(100, -10)).toBe(true);
    expect(isEdgeGuarded(Number.NaN, 412)).toBe(true);
  });
});

describe("classifyHorizontalSwipe (direction lock & vertical cancel)", () => {
  test("feed swipe locks at |dx| >= 14 && |dx| > |dy| * 1.6, cancels at |dy| >= 10", () => {
    expect(classifyHorizontalSwipe(8, 2, FEED_LOCK)).toBe("pending");
    expect(classifyHorizontalSwipe(13.9, 0, FEED_LOCK)).toBe("pending");
    expect(classifyHorizontalSwipe(14, 0, FEED_LOCK)).toBe("horizontal");
    expect(classifyHorizontalSwipe(-14, 8, FEED_LOCK)).toBe("horizontal"); // 14 > 8 * 1.6 (12.8)
    expect(classifyHorizontalSwipe(14, 9, FEED_LOCK)).toBe("pending"); // 14 <= 14.4, dy < 10
    expect(classifyHorizontalSwipe(14, 10, FEED_LOCK)).toBe("cancel"); // dy >= 10, ratio not met
    expect(classifyHorizontalSwipe(0, 10, FEED_LOCK)).toBe("cancel");
    expect(classifyHorizontalSwipe(-3, -12, FEED_LOCK)).toBe("cancel");
    expect(classifyHorizontalSwipe(24, 10, FEED_LOCK)).toBe("horizontal"); // fast shallow move: 24 > 16
  });

  test("dest bar swipe locks at |dx| >= 10 && |dx| > |dy| * 1.3", () => {
    expect(classifyHorizontalSwipe(9, 0, DEST_LOCK)).toBe("pending");
    expect(classifyHorizontalSwipe(10, 0, DEST_LOCK)).toBe("horizontal");
    expect(classifyHorizontalSwipe(-10, 7, DEST_LOCK)).toBe("horizontal"); // 10 > 9.1
    expect(classifyHorizontalSwipe(10, 8, DEST_LOCK)).toBe("pending"); // 10 <= 10.4
    expect(classifyHorizontalSwipe(5, 10, DEST_LOCK)).toBe("cancel");
  });
});

describe("snapshotAgentOrder & resolveSwipeNeighbor", () => {
  test("snapshots visible rail order without duplicates or empty names", () => {
    const snap = snapshotAgentOrder(["AtlasBot", "", "BorealBot", "AtlasBot", "CedarBot"], "AtlasBot");
    expect(snap).toEqual(["AtlasBot", "BorealBot", "CedarBot"]);
  });

  test("resolves adjacent neighbors without wrap-around", () => {
    const bots = ["AtlasBot", "BorealBot", "CedarBot"];
    // At index 0 (start): swipe right (dx > 0) hits start boundary -> null; swipe left (dx < 0) -> index 1
    expect(resolveSwipeNeighbor(bots, 0, 50)).toBeNull();
    expect(resolveSwipeNeighbor(bots, 0, -50)).toEqual({ target: "BorealBot", targetIndex: 1, step: 1 });

    // At index 1 (middle): both directions valid
    expect(resolveSwipeNeighbor(bots, 1, 50)).toEqual({ target: "AtlasBot", targetIndex: 0, step: -1 });
    expect(resolveSwipeNeighbor(bots, 1, -50)).toEqual({ target: "CedarBot", targetIndex: 2, step: 1 });

    // At index 2 (end): swipe left (dx < 0) hits end boundary -> null; swipe right (dx > 0) -> index 1
    expect(resolveSwipeNeighbor(bots, 2, -50)).toBeNull();
    expect(resolveSwipeNeighbor(bots, 2, 50)).toEqual({ target: "BorealBot", targetIndex: 1, step: -1 });

    // Single item or unknown index -> disabled
    expect(resolveSwipeNeighbor(["AtlasBot"], 0, -50)).toBeNull();
    expect(resolveSwipeNeighbor(bots, -1, -50)).toBeNull();
    expect(resolveSwipeNeighbor(bots, 1, 0)).toBeNull();
  });
});

describe("resolveOpenSessionOrder (destination bar swipe order)", () => {
  const mkChan = (key: string, title: string, extra: Partial<ChatChannel> = {}): ChatChannel => ({
    key,
    source: "orca",
    title,
    state: "open",
    ...extra,
  });

  test("follows sheet order: Home first, then open conversations newest-first; excludes closed/paused/offline", () => {
    const channels: ChatChannel[] = [
      mkChan("c-old", "Older open", { lastActivityAt: 1_000 }),
      mkChan("c-closed", "Archived", { state: "offline", closed: true, lastActivityAt: 9_000 }),
      mkChan("c-home", "Home", { home: true, lastActivityAt: 500 }),
      mkChan("c-paused", "Paused", { state: "paused", lastActivityAt: 8_000 }),
      mkChan("c-new", "Newest open", { lastActivityAt: 5_000 }),
      mkChan("c-mid", "Mid open", { lastActivityAt: 3_000 }),
    ];
    const model = buildSessionSwitcherModel({
      channels,
      agent: "AtlasBot",
      selectedKey: "c-new",
      fallbackHome: "Home",
      fallbackDefault: "Messages",
    });
    const ordered = resolveOpenSessionOrder(model);
    expect(ordered.map((x) => x.channel.key)).toEqual(["c-home", "c-new", "c-mid", "c-old"]);
    expect(resolveOpenSessionOrder(null)).toEqual([]);
  });
});

describe("dampedDragOffset & commit thresholds", () => {
  test("boundary rubber-band stays strictly within [0, maxRubber] (28px feed / 14px dest)", () => {
    expect(dampedDragOffset(0, false, { maxDrag: FEED_DRAG_MAX_PX, maxRubber: FEED_RUBBER_MAX_PX })).toBe(0);
    const smallEdge = dampedDragOffset(40, false, { maxDrag: FEED_DRAG_MAX_PX, maxRubber: FEED_RUBBER_MAX_PX });
    const hugeEdge = dampedDragOffset(400, false, { maxDrag: FEED_DRAG_MAX_PX, maxRubber: FEED_RUBBER_MAX_PX });
    expect(smallEdge).toBeGreaterThan(0);
    expect(smallEdge).toBeLessThan(hugeEdge);
    expect(hugeEdge).toBeLessThanOrEqual(FEED_RUBBER_MAX_PX);
    expect(hugeEdge).toBeGreaterThanOrEqual(24);

    const negDest = dampedDragOffset(-300, false, { maxDrag: DEST_DRAG_MAX_PX, maxRubber: DEST_RUBBER_MAX_PX });
    expect(negDest).toBeLessThan(0);
    expect(Math.abs(negDest)).toBeLessThanOrEqual(DEST_RUBBER_MAX_PX);
  });

  test("neighbor drag follows finger gently up to maxDrag", () => {
    const mid = dampedDragOffset(-60, true, { maxDrag: FEED_DRAG_MAX_PX, maxRubber: FEED_RUBBER_MAX_PX });
    const far = dampedDragOffset(-300, true, { maxDrag: FEED_DRAG_MAX_PX, maxRubber: FEED_RUBBER_MAX_PX });
    expect(mid).toBeLessThan(0);
    expect(Math.abs(mid)).toBeGreaterThan(20);
    expect(Math.abs(far)).toBeLessThanOrEqual(FEED_DRAG_MAX_PX);
  });

  test("feed swipe commits on |dx| >= 64px OR brisk flick, never at boundary", () => {
    expect(FEED_COMMIT_PX).toBe(64);
    expect(shouldCommitFeedSwipe({ dx: -64, elapsedMs: 400, hasNeighbor: true })).toBe(true);
    expect(shouldCommitFeedSwipe({ dx: 64, elapsedMs: 400, hasNeighbor: true })).toBe(true);
    expect(shouldCommitFeedSwipe({ dx: -63, elapsedMs: 400, hasNeighbor: true })).toBe(false);
    expect(shouldCommitFeedSwipe({ dx: -100, elapsedMs: 200, hasNeighbor: false })).toBe(false);
    // Brisk flick
    expect(shouldCommitFeedSwipe({ dx: -FEED_FLICK_MIN_PX, elapsedMs: 50, velocityPxPerMs: -0.6, hasNeighbor: true })).toBe(true);
    // Reversed flick velocity (dragged left then bounced right) does not commit
    expect(shouldCommitFeedSwipe({ dx: -40, elapsedMs: 80, velocityPxPerMs: 0.6, hasNeighbor: true })).toBe(false);
  });

  test("dest bar swipe commits at |dx| >= 28px when neighbor exists", () => {
    expect(DEST_COMMIT_PX).toBe(28);
    expect(shouldCommitDestSwipe({ dx: -28, hasNeighbor: true })).toBe(true);
    expect(shouldCommitDestSwipe({ dx: 28, hasNeighbor: true })).toBe(true);
    expect(shouldCommitDestSwipe({ dx: -27.5, hasNeighbor: true })).toBe(false);
    expect(shouldCommitDestSwipe({ dx: -48, hasNeighbor: false })).toBe(false);
  });

  test("recentHorizontalVelocity computes signed velocity over recent ~120ms window", () => {
    const samples = [
      { x: 200, time: 0 },
      { x: 195, time: 100 },
      { x: 180, time: 200 },
      { x: 140, time: 250 },
    ];
    const v = recentHorizontalVelocity(samples, 110, 290);
    expect(v).toBeLessThan(-0.5);
  });
});

describe("hasHorizontalScrollRoom (code block / table protection)", () => {
  test("protects horizontal scrollers with room in drag direction", () => {
    const preAtStart = { scrollWidth: 640, clientWidth: 320, scrollLeft: 0, overflowX: "auto" };
    // Finger drags left (dx < 0) -> scrolls content right -> has room!
    expect(hasHorizontalScrollRoom([preAtStart], -20)).toBe(true);
    // Finger drags right (dx > 0) -> already at scrollLeft=0 -> no room left -> bot swipe allowed
    expect(hasHorizontalScrollRoom([preAtStart], 20)).toBe(false);

    const preMid = { scrollWidth: 640, clientWidth: 320, scrollLeft: 120, overflowX: "scroll" };
    expect(hasHorizontalScrollRoom([preMid], -20)).toBe(true);
    expect(hasHorizontalScrollRoom([preMid], 20)).toBe(true);

    const preAtEnd = { scrollWidth: 640, clientWidth: 320, scrollLeft: 320, overflowX: "auto" };
    // Already scrolled all the way right -> finger dragging left has no more scroll room -> bot swipe allowed
    expect(hasHorizontalScrollRoom([preAtEnd], -20)).toBe(false);
    // Finger dragging right still has room to scroll back left
    expect(hasHorizontalScrollRoom([preAtEnd], 20)).toBe(true);
  });

  test("ignores non-scrollable or hidden-overflow ancestors", () => {
    expect(hasHorizontalScrollRoom([{ scrollWidth: 320, clientWidth: 320, scrollLeft: 0, overflowX: "auto" }], -30)).toBe(false);
    expect(hasHorizontalScrollRoom([{ scrollWidth: 640, clientWidth: 320, scrollLeft: 0, overflowX: "hidden" }], -30)).toBe(false);
    expect(hasHorizontalScrollRoom([{ scrollWidth: 640, clientWidth: 320, scrollLeft: 0, overflowX: "visible" }], -30)).toBe(false);
  });
});

describe("chat swipe CSS & hygiene invariants", () => {
  test("71-chat-swipe.css defines transparent tap highlight, continuous corners, 8-Bit/Terminal 0px, and reduced-motion rules", () => {
    const css = readFileSync(join(ROOT, "src/client/styles/71-chat-swipe.css"), "utf8");
    expect(css).toContain("-webkit-tap-highlight-color: transparent");
    expect(css).toContain("corner-shape: var(--corner-curve, round)");
    expect(css).toContain('html:is([data-design="eight"], [data-design="terminal"])');
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain('body[data-user-motion="off"]');
    expect(css).toContain("touch-action: pan-x pan-y");
  });
});
