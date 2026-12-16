import { describe, expect, test } from "bun:test";
import type { Card } from "../../src/shared/types";
import { AmbiguousSendError, apiGet, apiPost, ApiError } from "../../src/client/api";
import { queueStage, selectedCount, type QueueContext } from "../../src/client/queue-status";
import { DeckState } from "../../src/client/state";
import { shouldDismiss } from "../../src/client/sheets/mobile";

const context: QueueContext = {
  loaded: true, disconnected: false, demo: false, hasInbox: true, awaitingBot: 0, working: 0, entries: [],
};
function afterSelection() {
  const state = new DeckState();
  state.load([{ id: "q1", botName: "Inbox", itemNumber: 1 } as Card], [], "live");
  state.take("decide", "left");
  return state;
}

describe("inbox states", () => {
  test("the first empty snapshot is distinct from a slow or failed fetch", () => {
    const state = new DeckState();
    expect(queueStage(state, { ...context, loaded: false })).toBe("loading");
    expect(queueStage(state, { ...context, loaded: false, disconnected: true })).toBe("offline");
    expect(queueStage(state, context)).toBe("welcome");
    state.errors.push("one provider is unavailable");
    expect(queueStage(state, context)).toBe("partial");
  });
  test("wait for a real receipt, even when an empty filter or offline refresh intervenes", () => {
    const state = afterSelection();
    state.filterBot = "Inbox";
    for (const progress of ["pending", "sending", "verifying"] as const) {
      expect(queueStage(state, { ...context, disconnected: true, entries: [{ state: progress }] })).toBe(progress);
    }
    expect(queueStage(state, { ...context, entries: [{ state: "pending" }, { state: "verifying" }] })).toBe("verifying");
    expect(queueStage(state, context)).toBe("filtered");
    state.filterBot = null;
    expect(queueStage(state, { ...context, awaitingBot: 1 })).toBe("working");
    expect(queueStage(state, { ...context, working: 1 })).toBe("working");
    expect(queueStage(state, { ...context, entries: [{ state: "sent" }] })).toBe("done");
    expect(queueStage(state, { ...context, demo: true, working: 2 })).toBe("done");
  });
  test("a refused or uncertain action does not increment the delivered count", () => {
    const state = afterSelection();
    expect(selectedCount(state)).toBe(1);
    state.history[0]!.deliveryIssue = "changed";
    expect(selectedCount(state)).toBe(0);
    expect(queueStage(state, context)).toBe("changed");
    state.history[0]!.deliveryIssue = "unknown";
    expect(selectedCount(state)).toBe(0);
    expect(queueStage(state, context)).toBe("uncertain");
  });
  test("an answer refused by a deadline default: went ahead (expired) and stopped read differently", () => {
    const state = afterSelection();
    state.history[0]!.deliveryIssue = "expired";
    expect(queueStage(state, context)).toBe("expired");
    state.history[0]!.deliveryIssue = "stopped";
    expect(selectedCount(state)).toBe(0);
    expect(queueStage(state, context)).toBe("stopped");
  });
  test("a hold or a small title drag does not dismiss a sheet", () => {
    expect(shouldDismiss(39, 7, 510)).toBe(false);
    expect(shouldDismiss(52, 360, 510)).toBe(false);
    expect(shouldDismiss(65, 77, 510)).toBe(true);
    expect(shouldDismiss(128, 510, 510)).toBe(true);
  });
});

describe("unusable replies", () => {
  const reply = (body: string): typeof fetch => Object.assign(
    async () => new Response(body, { status: 200 }), { preconnect() {} },
  );
  test("an intermediary page or a truncated response cannot settle a pending action", async () => {
    for (const text of ["{}", "null", "<html>Reconnect</html>", '{"ok":', "[]", '{"ok":"true"}']) {
      await expect(apiPost("/api/decide", {}, { fetchImpl: reply(text) })).rejects.toBeInstanceOf(AmbiguousSendError);
    }
  });
  test("malformed reads do not produce a false empty queue", async () => {
    for (const text of ["", "null", "<html>Offline</html>", "[]"]) {
      await expect(apiGet("/api/queue", { fetchImpl: reply(text) })).rejects.toBeInstanceOf(ApiError);
    }
  });
});
