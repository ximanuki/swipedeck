import { describe, expect, test } from "bun:test";
import { decisionRuns, originalUnits, phrases, protectedSpans } from "../../src/client/typography";

describe("typography (jp-editorial-engine segmentation & protected spans)", () => {
  const ATLAS =
    "ATLAS 4コマ全5話+3図解の「全編漫画×図解版」へリンクを更新しました。確認のうえ、docs-wiki 構築を完了してよいですか？";
  const DAILY = "12/16 06:22のGrok Bot 回復まで、DailyBotの定時バッチをどう運用しますか？";
  const OPT = "完了+全 Bot の基本設定へ2行の案内文も展開する";

  test("phrases joins back to exact byte-identical original text", () => {
    for (const s of [ATLAS, DAILY, OPT]) {
      expect(phrases(s).join("")).toBe(s);
    }
  });

  test("never splits inside quotes, proper nouns, times, or compound specs", () => {
    const atlasParts = phrases(ATLAS);
    expect(atlasParts.some((p) => p.includes("「全編漫画×図解版」"))).toBe(true);
    expect(atlasParts.some((p) => p.includes("docs-wiki"))).toBe(true);
    expect(atlasParts.some((p) => p.includes("ATLAS"))).toBe(true);
    expect(atlasParts.some((p) => p.includes("4コマ全5話+3図解"))).toBe(true);

    const dailyParts = phrases(DAILY);
    expect(dailyParts.some((p) => p.includes("12/16 06:22"))).toBe(true);
    expect(dailyParts.some((p) => p.includes("Grok Bot"))).toBe(true);
    expect(dailyParts.some((p) => p.includes("DailyBot"))).toBe(true);
  });

  test("protectedSpans detects dates/times, quotes, and proper nouns", () => {
    const spans = protectedSpans(DAILY).map(([a, b]) => DAILY.slice(a, b));
    expect(spans).toContain("12/16 06:22");
    expect(spans).toContain("Grok Bot");
    expect(spans).toContain("DailyBot");
  });

  test("decisionRuns preserves exact text and groups quantities/tokens", () => {
    const runs = decisionRuns(OPT);
    expect(runs.map((r) => r.text).join("")).toBe(OPT);
    expect(runs.some((r) => r.together && r.text === "2行")).toBe(true);
    expect(runs.some((r) => r.together && r.text === "Bot")).toBe(true);
  });

  test("originalUnits maps NBSP/word-joiner output back to verbatim source characters", () => {
    expect(originalUnits("Grok Botを確認", ["Grok\u00a0Bot", "\u2060を", "確認"])).toEqual(["Grok Bot", "を", "確認"]);
  });
});
