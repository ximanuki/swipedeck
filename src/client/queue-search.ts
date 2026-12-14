import type { Card } from "../shared/types";
import { isSnoozedBy } from "./snooze";

export type Scope = "all" | "review" | "later";

export function preview(card: Card): string {
  return card.layers.decide || card.question || card.gist || card.title;
}

const fold = (value: string): string => value.normalize("NFKC").toLowerCase();

export function searchQueue(cards: readonly Card[], snoozed: ReadonlySet<string>, scope: Scope, query: string): Card[] {
  const terms = fold(query).trim().split(/\s+/).filter(Boolean);
  return cards.filter((card) => {
    if (isSnoozedBy(snoozed, card) !== (scope === "later")) return false;
    if (scope === "review" && !card.risk.irreversible && !card.risk.suspected) return false;
    if (!terms.length) return true;
    const text = fold([card.botName, "#" + card.itemNumber, card.title, card.chatTitle, preview(card),
      card.layers.stopped, card.layers.reassurance, ...card.questions.map((q) => q.prompt)].join(" "));
    return terms.every((term) => text.includes(term));
  });
}
