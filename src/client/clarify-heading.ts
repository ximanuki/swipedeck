// The two translations share a draw so switching languages never advances the sheet.
export const CLARIFY_HEADINGS = [
  { ja: "どこがわからんかな？", en: "What's unclear here?" },
  { ja: "どのへんがモヤる？", en: "Which part feels fuzzy?" },
  { ja: "どこを噛み砕こうか？", en: "Where should we zoom in?" },
  { ja: "なにが引っかかった？", en: "What's tripping this up?" },
  { ja: "どのあたりが迷う？", en: "Want a closer look?" },
  { ja: "どこから見直そうか？", en: "Where should we start?" },
] as const;

export type ClarifyHeading = (typeof CLARIFY_HEADINGS)[number];

/** Each cycle starts with the welcome line, then draws the rest without replacement. */
export function* clarifyHeadings(): Generator<ClarifyHeading, never> {
  while (true) {
    yield CLARIFY_HEADINGS[0];
    const remaining = CLARIFY_HEADINGS.slice(1);
    while (remaining.length) {
      const i = Math.floor(Math.random() * remaining.length);
      yield remaining.splice(i, 1)[0]!;
    }
  }
}
