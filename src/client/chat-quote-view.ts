// Quote frame inside an owner bubble, the "replying to" bar above the composer, and the jump back
// to the quoted message (#414). Every string goes through textContent; the snippet is never parsed
// as Markdown and the frame never contains a link.
import type { ChatQuote } from "../shared/agent-chat";
import { icon } from "./icons";

export const QUOTE_HIGHLIGHT_MS = 1600;

export interface QuoteLabels {
  speaker: (quote: ChatQuote) => string;
  time: (quote: ChatQuote) => string;
  jumpAria: (quote: ChatQuote, vars: { who: string; time: string; snippet: string }) => string;
}

/** `button.thread-quote`: "↩ speaker · time" over a one-line snippet. */
export function renderQuoteFrame(quote: ChatQuote, labels: QuoteLabels, onJump: (quote: ChatQuote) => void): HTMLButtonElement {
  const who = labels.speaker(quote);
  const time = labels.time(quote);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "thread-quote";
  btn.dataset.quoteId = quote.messageId;
  btn.setAttribute("data-testid", "thread-quote");
  btn.setAttribute("aria-label", labels.jumpAria(quote, { who, time, snippet: quote.snippet }));
  const head = document.createElement("span");
  head.className = "thread-quote-head";
  const name = document.createElement("span");
  name.className = "thread-quote-who";
  name.textContent = who + " · " + time;
  head.append(icon("reply"), name);
  const snippet = document.createElement("span");
  snippet.className = "thread-quote-snippet";
  snippet.textContent = quote.snippet;
  btn.append(head, snippet);
  btn.addEventListener("click", (event) => {
    event.preventDefault();
    onJump(quote);
  });
  return btn;
}

export function paintReplyBar(
  els: { bar: HTMLElement; head: HTMLElement; snippet: HTMLElement },
  view: { head: string; snippet: string } | null,
): void {
  if (!view) {
    els.bar.hidden = true;
    els.head.textContent = "";
    els.snippet.textContent = "";
    return;
  }
  els.head.textContent = view.head;
  els.snippet.textContent = view.snippet;
  els.bar.hidden = false;
}

/** Highlight bookkeeping that survives a poll repaint. */
export function createQuoteJumper(o: {
  feed: HTMLElement;
  reduced: () => boolean;
  announce: (message: string) => void;
  missingText: () => string;
  now?: () => number;
}) {
  const now = o.now ?? (() => performance.now());
  let target: { id: string; until: number } | null = null;
  let timer = 0;
  const rowFor = (id: string) =>
    Array.from(o.feed.querySelectorAll<HTMLElement>(".thread-line")).find((r) => r.dataset.msgId === id) ?? null;
  const clear = () => {
    clearTimeout(timer);
    target = null;
    for (const r of o.feed.querySelectorAll<HTMLElement>(".thread-line.is-quote-target")) r.classList.remove("is-quote-target");
  };
  const apply = () => {
    if (!target) return;
    const left = target.until - now();
    if (left <= 0) return clear();
    const row = rowFor(target.id);
    row?.classList.add("is-quote-target");
    if (row) row.dataset.quoteMotion = o.reduced() ? "static" : "flash";
    clearTimeout(timer);
    timer = window.setTimeout(clear, left);
  };
  return {
    jump(quote: ChatQuote): boolean {
      const row = rowFor(quote.messageId);
      if (!row) {
        o.announce(o.missingText());
        return false;
      }
      clear();
      const feedRect = o.feed.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const top = o.feed.scrollTop + (rowRect.top - feedRect.top) - Math.max(0, (o.feed.clientHeight - rowRect.height) / 2);
      const max = o.feed.scrollHeight - o.feed.clientHeight;
      o.feed.scrollTo({ top: Math.max(0, Math.min(max, top)), behavior: o.reduced() ? "auto" : "smooth" });
      target = { id: quote.messageId, until: now() + QUOTE_HIGHLIGHT_MS };
      apply();
      row.querySelector<HTMLButtonElement>(".thread-actions-trigger")?.focus({ preventScroll: true });
      return true;
    },
    /** Call after every feed repaint. */
    afterPaint: apply,
    clear,
  };
}
