import { expect, test } from "bun:test";
import { updateBridge, updateState } from "../../src/client/android-update";

test("web, PWA, OSS, detached WebView and HTTP never offer updates", () => {
  const bridge = { postMessage() {}, onmessage() {} };
  const location = { protocol: "https:" };
  for (const page of [null, { location }, { location, SwipedeckAndroid: {} },
    { location, SwipedeckUpdate: {} }, { location: { protocol: "http:" }, SwipedeckUpdate: bridge },
    { get SwipedeckUpdate() { throw Error(); } }]) expect(updateBridge(page)).toBeNull();
  expect(updateBridge({ location, SwipedeckUpdate: bridge })).toBe(bridge);
});

test("a supported native response with valid release state is required", () => {
  const s = { supported: true, current: "0.6", name: "0.7", phase: "available" as const, size: 928, notes: "<b>text</b>", percent: 0 };
  expect(updateState(JSON.stringify(s))).toEqual(s);
  for (const patch of [{ supported: false }, { supported: 1 }, { current: "" }, { name: null },
    { notes: {} }, { percent: 101 }, { size: 0 }, { phase: "unknown" }]) {
    expect(updateState(JSON.stringify({ ...s, ...patch }))).toBeNull();
  }
  for (const message of [undefined, null, "{}", "404", "bad", s]) expect(updateState(message)).toBeNull();
});
