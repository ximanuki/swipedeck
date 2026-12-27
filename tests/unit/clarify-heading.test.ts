import { expect, test } from "bun:test";
import { CLARIFY_HEADINGS, clarifyHeadings } from "../../src/client/clarify-heading";
import { localizeHistorySummary } from "../../src/client/history-detail";
import { JA, resetLocaleForTests, setLocale } from "../../src/client/i18n";

test("the first Clarify heading is fixed, all translations are short and distinct", () => {
  expect(CLARIFY_HEADINGS[0]).toEqual({ ja: "どこがわからんかな？", en: "What's unclear here?" });
  expect(CLARIFY_HEADINGS.map(h => h.ja)).toEqual([
    "どこがわからんかな？",
    "どのへんがモヤる？",
    "どこがきになる？",
    "なにがひっかかる？",
    "どのへんがまよう？",
    "どこがピンとこない？",
  ]);
  for (const lang of ["ja", "en"] as const) {
    const pool = CLARIFY_HEADINGS.map(h => h[lang]);
    expect(new Set(pool).size).toBe(pool.length);
    for (const text of pool) {
      expect(text).toMatch(/^\S.*[?？]$/);
      expect(text.length).toBeLessThanOrEqual(lang === "ja" ? 10 : 24);
    }
  }
});

test("each page starts fresh and every cycle reaches all headings without adjacent repeats", () => {
  const draws = clarifyHeadings();
  let last;
  for (let cycle = 0; cycle < 3; cycle++) {
    const seen = new Set();
    for (const _ of CLARIFY_HEADINGS) {
      const next = draws.next().value;
      if (!last) expect(next).toBe(CLARIFY_HEADINGS[0]);
      expect(next.ja).not.toBe(last?.ja);
      expect(next.en).not.toBe(last?.en);
      seen.add(next);
      last = next;
    }
    expect(seen).toEqual(new Set(CLARIFY_HEADINGS));
  }
  expect(clarifyHeadings().next().value).toBe(CLARIFY_HEADINGS[0]);
});

test("わからん is display-only and only the generated history prefix changes", () => {
  const raw = "分からん: 言葉が難しい（分からん）";
  try {
    setLocale("ja", { persist: false });
    expect(Object.values(JA).some(text => text.includes("分からん"))).toBe(false);
    expect(localizeHistorySummary(raw, "clarify")).toBe("わからん: 言葉が難しい（分からん）");
    expect(localizeHistorySummary(raw, "comment")).toBe(raw);
    expect(localizeHistorySummary(raw)).toBe(raw);
    setLocale("en", { persist: false });
    expect(localizeHistorySummary(raw, "clarify")).toBe("Clarify: 言葉が難しい（分からん）");
  } finally {
    resetLocaleForTests();
  }
});
