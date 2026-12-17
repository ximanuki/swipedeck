// The bot's latest reply in the chat's "recent conversation in Orca" view.
//
// Orca's own preview of it (`lastSaid`) is one flattened line cut at a fixed length. When the chat's
// journal holds the whole reply (`recent.saidFull`), it is drawn with the reply bubbles' own
// Markdown renderer, a long one folded under a "read more" button. Otherwise the flattened preview
// is drawn with its lines put back (`renderChatPreview`), ending in "…" when Orca cut it.
// Strictly DOM APIs: no innerHTML.

import type { AgentThread } from "../shared/agent-chat";
import { t } from "./i18n";
import { icon } from "./icons";
import { renderChatPreview, renderMarkdownBlock } from "./markdown";

type Recent = NonNullable<AgentThread["recent"]>;

/** A whole reply longer than this (characters or lines) opens folded, under "read more". */
export const RECENT_FOLD_CHARS = 360;
export const RECENT_FOLD_LINES = 10;

/** Whether a whole reply opens folded. */
export function recentFolds(full: string): boolean {
  return full.length > RECENT_FOLD_CHARS || full.split("\n").length > RECENT_FOLD_LINES;
}

let ids = 0;

/**
 * The reply's view: its words (`.thread-answer.is-md`) and, for a long whole reply, the button that
 * unfolds it. `open` is whether the reader already unfolded this reply; `onToggle` hears each change.
 */
export function recentReplyView(
  recent: Pick<Recent, "said" | "saidCut" | "saidFull" | "saidFullCut">,
  opts: { open?: boolean; onToggle?: (open: boolean) => void } = {},
): HTMLElement[] {
  const said = document.createElement("div");
  said.className = "thread-answer is-md";
  said.dir = "auto";
  said.setAttribute("data-testid", "chat-recent-said");
  const full = recent.saidFull ?? "";
  if (!full) {
    renderChatPreview(said, recent.said ?? "", { cut: recent.saidCut === true });
    return recent.saidCut ? [said, cutNote()] : [said];
  }
  said.classList.add("is-full");
  renderMarkdownBlock(said, full, { chat: true });
  if (recent.saidFullCut) {
    // Past the longest reply this view carries: the cut shows, as in a cut preview.
    const more = document.createElement("p");
    more.className = "thread-answer-cut";
    more.textContent = "…";
    said.append(more);
  }
  if (!recentFolds(full)) return recent.saidFullCut ? [said, cutNote()] : [said];
  const id = "chatRecentSaid" + ++ids;
  said.id = id;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "thread-more";
  button.setAttribute("data-testid", "chat-recent-more");
  button.setAttribute("aria-controls", id);
  const label = document.createElement("span");
  const mark = icon("down");
  mark.classList.add("thread-more-mark");
  button.append(label, mark);
  const paint = (open: boolean) => {
    said.classList.toggle("is-folded", !open);
    button.setAttribute("aria-expanded", String(open));
    label.textContent = t(open ? "chat.readLess" : "chat.readMore");
  };
  paint(opts.open === true);
  button.addEventListener("click", () => {
    const open = button.getAttribute("aria-expanded") !== "true";
    paint(open);
    opts.onToggle?.(open);
  });
  return recent.saidFullCut ? [said, button, cutNote()] : [said, button];
}

/**
 * The note under a reply this view could not show whole: it says the words stop where they were
 * cut and where the rest can be read (the same chat in Orca).
 */
function cutNote(): HTMLElement {
  const note = document.createElement("p");
  note.className = "thread-cut-note";
  note.setAttribute("data-testid", "chat-recent-cut-note");
  const mark = icon("page");
  mark.classList.add("thread-cut-note-mark");
  const words = document.createElement("span");
  words.textContent = t("chat.recentCut");
  note.append(mark, words);
  return note;
}

/**
 * After the feed is painted: a folded reply that turned out to fit is shown whole, without the
 * button (only once it has a size, so a hidden sheet keeps the fold).
 */
export function settleRecentFold(root: ParentNode): void {
  for (const said of Array.from(root.querySelectorAll<HTMLElement>(".thread-answer.is-folded"))) {
    if (!said.clientHeight || said.scrollHeight > said.clientHeight + 2) continue;
    said.classList.remove("is-folded");
    const button = said.id ? root.querySelector<HTMLElement>(`.thread-more[aria-controls="${said.id}"]`) : null;
    button?.remove();
  }
}
