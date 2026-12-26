// What the stamp and the waiting-to-send bar call an answer: "推奨で決裁" only when it is the recommended one.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { choiceForPick } from "../../src/shared/answer";
import type { AnswerPick, Card } from "../../src/shared/types";
import { installMiniDom, type InstalledDom } from "./helpers/mini-dom";

let dom: InstalledDom;
let stampForChoice: typeof import("../../src/client/live-runtime").stampForChoice;
beforeAll(async () => {
  dom = installMiniDom({ language: "ja-JP" });
  ({ stampForChoice } = await import("../../src/client/live-runtime"));
});
afterAll(() => dom.restore());

const choices = { right: { kind: "reply", label: "A", recommended: true, replyIndex: 0 }, left: { kind: "reply", label: "B", recommended: false, replyIndex: 1 }, up: null, down: null };
const card = { choices, questions: [0, 1, 2].map(() => ({ choices, more: [] })) } as unknown as Card;
const stamp = (...picks: AnswerPick[]) => {
  const all = picks.map((p) => choiceForPick(card, p));
  return stampForChoice(all.at(-1)!, all).text;
};

test("several questions are 'the recommended' only when every answer is", () => {
  expect(stamp({ q: 0, dir: "right" })).toBe("推奨で決裁");
  expect(stamp({ q: 0, dir: "left" })).toBe("決裁");
  expect(stamp({ q: 0, dir: "right" }, { q: 1, dir: "right" })).toBe("推奨で決裁");
  expect(stamp({ q: 0, dir: "right" }, { q: 1, dir: "left" })).toBe("決裁");
  // The last question holds the recommended answer, but the one chosen last (after going back) does not.
  expect(stamp({ q: 0, dir: "left" }, { q: 1, dir: "right" })).toBe("決裁");
  expect(stamp({ q: 0, comment: "別の案で" }, { q: 1, dir: "right" }, { q: 2, dir: "right" })).toBe("決裁");
});
