import { expect, test } from "bun:test";
import { DraftAttachments, invalidAttachments } from "../../src/client/draft-attachments";
import type { StagedAttachment } from "../../src/client/chat-attachments";
import { OverlayStack } from "../../src/client/overlay-stack";
import { hasUnsavedInput } from "../../src/client/unsaved-input";
import type { TargetSnapshot } from "../../src/client/target";

test("only work blocks destructive navigation, regardless of the current view", () => {
  const idle = {
    chat: false, drawer: false, clarify: "  ", pending: false, saving: false,
    cards: [], changedSelection: () => false,
  };
  for (const screen of ["settings", "history", "navigator"]) {
    const state = { ...idle, screen };
    expect(hasUnsavedInput(state)).toBe(false);
  }
  for (const work of [{ chat: true }, { drawer: true }, { clarify: "why?" }, { pending: true }, { saving: true }]) {
    expect(hasUnsavedInput({ ...idle, ...work })).toBe(true);
  }
  const card = { step: 0, armedMore: null, note: "", selected: [], picks: [] };
  expect(hasUnsavedInput({ ...idle, cards: [["a", card]] })).toBe(false);
  expect(hasUnsavedInput({ ...idle, cards: [["a", { ...card, draftNote: "draft" }]] })).toBe(true);
  expect(hasUnsavedInput({ ...idle, cards: [["a", { ...card, answerDrafts: [{ note: "answer" }] }]] })).toBe(true);
});

const target: TargetSnapshot = { cardId: "a", source: "live", itemNumber: 1, bot: "A", title: "First", askEventId: "one" };
const file = (c: string): StagedAttachment => ({
  localId: c, kind: "text", name: "draft.txt", size: 12, status: "ready",
  attachment: { id: c.repeat(32), name: "draft.txt", mime: "text/plain", size: 12, kind: "text" },
});

test("staging follows the exact target and preserves uploads settling behind another card", () => {
  const drafts = new DraftAttachments();
  const pending = file("a");
  pending.status = "uploading";
  drafts.keep(target, "comment", { items: [pending] });
  expect(drafts.hasStaged()).toBe(true);
  expect(drafts.take({ ...target, cardId: "b" }, "comment")).toBeUndefined();
  expect(drafts.take(target, "answer")).toBeUndefined();
  pending.status = "ready";
  const restored = drafts.take(target, "comment")!;
  expect(restored.items[0]).toBe(pending);
  expect(restored.items[0]?.status).toBe("ready");
  drafts.keep(target, "comment", restored);
  expect(drafts.take({ ...target, askEventId: "two" }, "comment")).toEqual({ items: [], reselect: true });
  expect(drafts.hasStaged()).toBe(false);
});

test("discard only confirmed stale references, keeping valid and temporarily unreachable uploads", async () => {
  const entries = ["a", "b", "c", "d", "e", "!"].map(file);
  const request = (async (url: string, init: RequestInit) => {
    expect(init.method).toBe("HEAD");
    if (url.endsWith("e")) throw new Error("offline");
    return new Response(null, { status: url.endsWith("b") ? 404 : url.endsWith("c") ? 503 : url.endsWith("d") ? 401 : 200 });
  }) as unknown as typeof fetch;
  const invalid = await invalidAttachments(entries, request);
  expect(invalid.map((entry) => entry.localId)).toEqual(["b", "!"]);
});

test("a hanging HEAD times out without discarding the upload or permitting a send", async () => {
  const draft = [file("a")];
  const saved = draft[0]!.attachment;
  let aborted = false;
  let unavailable = false;
  const hanging = ((_url: string, { signal }: RequestInit) => new Promise<Response>((_, reject) => {
    signal?.addEventListener("abort", () => {
      aborted = true;
      reject(signal.reason);
    }, { once: true });
  })) as unknown as typeof fetch;
  const invalid = await invalidAttachments(draft, hanging, () => { unavailable = true; });
  expect(aborted).toBe(true);
  expect(unavailable).toBe(true);
  expect(invalid).toEqual([]);
  expect(draft[0]?.attachment).toBe(saved);
}, 10_000);

test("opening promotes, intervening closes and stale dialog events cannot pop the parent", () => {
  const stack = new OverlayStack<string>();
  const closed: string[] = [];
  const open = (key: string) => stack.open(key, () => {
    closed.push(key);
    stack.remove(key);
  });
  open("list");
  open("chat");
  open("media");
  expect(stack.back()).toBe(true);
  expect(closed).toEqual(["media"]);
  open("settings");
  open("chat");
  stack.remove("settings");
  stack.open("gone", () => { throw new Error("already dismissed"); }, () => false);
  stack.back();
  stack.back();
  expect(closed).toEqual(["media", "chat", "list"]);
  expect(stack.back()).toBe(false);
});

test("a cancelled confirmation consumes exactly one back, leaving the layer intact", () => {
  const stack = new OverlayStack<string>();
  let busy = true;
  stack.open("confirm", () => { if (!busy) stack.remove("confirm"); });
  expect(stack.back()).toBe(true);
  expect(stack.hasLayer()).toBe(true);
  busy = false;
  expect(stack.back()).toBe(true);
  expect(stack.hasLayer()).toBe(false);
});
