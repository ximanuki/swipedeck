import { decisionRuns } from "../../src/client/typography";
import { describe, expect, test } from "bun:test";
import { newCardUi, reconcileAskRound } from "../../src/client/card-view";
import { searchQueue } from "../../src/client/queue-search";
import { filterHistory } from "../../src/client/sheets/history";
import { snoozeKey, SnoozeStore } from "../../src/client/snooze";
import { DeckState } from "../../src/client/state";
import { phrases } from "../../src/client/typography";
import { buildSandboxDeck, SANDBOX_BOTS } from "../../src/server/sandbox-deck";
import type { HistoryRecord } from "../../src/shared/types";

function deck(): DeckState {
  const d = new DeckState();
  d.load(buildSandboxDeck(), SANDBOX_BOTS, "sandbox");
  return d;
}

describe("decision inbox", () => {
  test("search normalizes Japanese width, matches across fields and never moves the deck", () => {
    const d = deck(), ids = d.cards.map(c => c.id);
    const matches = searchQueue(d.cards, d.snoozedIds, "all", " ＲＥＬＥＡＳＥｂｏｔ　＃９３ 今すぐ ");
    expect(matches.map(c => c.id)).toEqual([ids[0]!]);
    expect(searchQueue(d.cards, d.snoozedIds, "all", "   ")).toHaveLength(ids.length);
    expect(searchQueue(d.cards, d.snoozedIds, "all", "Planner #93")).toHaveLength(0);
    expect(d.cards.map(c => c.id)).toEqual(ids);
    expect(d.processed).toBe(0);
  });
  test("review excludes snoozed cards and restores just the selected question", () => {
    const d = deck(), first = d.cards[0]!, second = d.cards[1]!;
    const store = new SnoozeStore(null);
    store.snooze(snoozeKey(first));
    store.snooze(second.id);
    d.setSnoozedIds(store.activeIds());
    expect(searchQueue(d.cards, d.snoozedIds, "review", "")).not.toContain(first);
    expect(searchQueue(d.cards, d.snoozedIds, "later", "")).toEqual([first, second]);
    expect(d.focusAsk(first.id, first.eventId)).toBe(false);
    store.restore(first);
    d.setSnoozedIds(store.activeIds());
    expect(searchQueue(d.cards, d.snoozedIds, "review", "")).toContain(first);
    expect(searchQueue(d.cards, d.snoozedIds, "later", "")).toEqual([second]);
    expect(d.focusAsk(first.id, first.eventId)).toBe(true);
    expect(d.current()?.id).toBe(first.id);
    expect(d.processed).toBe(0);
    store.restore(second);
    expect(store.activeIds().size).toBe(0);
  });
  test("a stale result cannot clear the current filter or follow a changed ask", () => {
    const d = deck(), first = d.cards[0]!;
    d.setFilter("DesignBot");
    expect(d.focusAsk(first.id, "later-event")).toBe(false);
    expect(d.filterBot).toBe("DesignBot");
    expect(d.focusAsk(first.id, first.eventId)).toBe(true);
    expect(d.filterBot).toBeNull();
  });
  test("new questions start with a clean disclosure state", () => {
    const ui = newCardUi();
    reconcileAskRound(ui, { eventId: "a" });
    ui.termsOpen = ui.evidenceOpen = true;
    ui.codeOpen = { 0: false };
    expect(reconcileAskRound(ui, { eventId: "b" })).toBe(true);
    expect(ui.termsOpen).toBeUndefined();
    expect(ui.evidenceOpen).toBe(false);
    expect(ui.codeOpen).toEqual({});
  });
  test("undoing replies in any order restores the original queue and count", () => {
    for (const order of [[0,1,2], [1,0,2], [2,1,0], [2,0,1], [0,2,1], [1,2,0]]) {
      for (const removed of [[0,1,2], [3,0,2], [1,4,3], [4,2,1]]) {
        const d = deck(), ids = d.cards.map(c => c.id);
        const e = removed.map(index => d.take("decide", "right", ids[index])!);
        for (const index of order) d.restore(e[index]!);
        expect(d.cards.map(c => c.id)).toEqual(ids);
        expect([d.processed, d.combo]).toEqual([0, 0]);
      }
    }
  });
  test("history matches agent, summary and ask number, excluding request metadata", () => {
    const h: HistoryRecord = { id:"answer", cardId:"inbox:demo", agent:"Planner", source:"inbox", title:"UI test", itemNumber:12, kind:"decide", summary:"テストを再実行", answeredAt:0, requestId:"opaque-key" };
    expect(filterHistory([h], "Ｐｌａｎｎｅｒ #１２ 再実行")).toEqual([h]);
    expect(filterHistory([h], "opaque-key")).toHaveLength(0);
  });
  test("editorial wrapping preserves raw Japanese, code-like text and literal strings", () => {
    for (const text of ["バージョン 0.2.0 を今すぐ公開しますか？", "A/B test", "テストを　もう一度  実行", "<i>日本語</i> & 1+2", "か\u3099", "え".repeat(600)]) {
      expect(phrases(text).join("")).toBe(text);
    }
  });
});

test("a deadline or rate is a single visual unit and the original text is unchanged", () => {
  const text = "12/16 06:22まで休止、12/16 07:30に再開。朝の枠（1本/日）は1〜2本から選択";
  const runs = decisionRuns(text);
  expect(runs.map(r => r.text).join("")).toBe(text);
  expect(runs.filter(r => r.together).map(r => r.text)).toEqual(["12/16 06:22", "12/16 07:30", "（1本/日）", "1〜2本"]);
  for (const raw of ["1件", "A <b>15台</b> & 30人", "12:30  14:00", "APIキーではありません", "👍 一般"]) {
    expect(decisionRuns(raw).map(r => r.text).join("")).toBe(raw);
  }
});


test("editorial boundaries survive protected Latin spaces, without editing the source", () => {
  const text = "ATLAS 4コマ全5話＋3図解の「全編漫画×図解版」へリンクを更新しました。確認のうえ、docs-wiki 構築を完了してよいですか？";
  const tokens = phrases(text);
  expect(tokens.length).toBeGreaterThan(3);
  expect(tokens.join("")).toBe(text);
  for (const token of ["ATLAS 4コマ", "全5話＋3図解", "「全編漫画×図解版」", "docs-wiki"]) {
    expect(tokens.some(w => w.includes(token))).toBe(true);
  }
  const time = "12/16 06:22のGrok Bot回復まで、DailyBotの定時バッチをどう運用しますか？";
  expect(phrases(time).some(w => w.includes("12/16 06:22"))).toBe(true);
  expect(phrases(time).some(w => w.includes("Grok Bot"))).toBe(true);
  for (const raw of ["API 2.0 を使いますか？", "UI\u00a0確認、HTMLとSDK。","A\u2060＋B：テスト","全角　スペースを  保持する"]) {
    expect(phrases(raw).join("")).toBe(raw);
  }
});
