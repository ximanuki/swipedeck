// Text a person typed (agent names, notes): up to 64 characters, possibly without a single break point.

/** `wrap` shows all of it over several lines; `clip` keeps one line, ends in "…" and keeps the full text in `title`. */
export type UserTextFit = "wrap" | "clip";

const KANA = /[\u3040-\u30FF]/;

/**
 * The only way to put typed text into the settings sheet: it picks how a long value is kept inside its
 * box, so a new place cannot forget to. The matching rules are `[data-user-text]` in 74-agent-tokens.css.
 */
export function setUserText<T extends HTMLElement>(el: T, text: string, fit: UserTextFit): T {
  el.dataset.userText = fit;
  el.textContent = text;
  // Japanese stays Japanese in the English UI: phrase-aware line breaks and screen readers go by `lang`.
  if (KANA.test(text)) el.lang = "ja";
  else el.removeAttribute("lang");
  if (fit === "clip") el.title = text;
  else el.removeAttribute("title");
  return el;
}
