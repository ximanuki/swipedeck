import type { CardUi } from "./card-view";

/** Work that would be lost with this document. Merely opening a view is never input. */
export function hasUnsavedInput(work: {
  drawer: boolean;
  chat: boolean;
  clarify: string;
  pending: boolean;
  saving: boolean;
  cards: Iterable<[string, CardUi]>;
  changedSelection: (id: string, ui: CardUi) => boolean;
}): boolean {
  if (work.drawer || work.chat || work.clarify.trim() || work.pending || work.saving) return true;
  for (const [id, ui] of work.cards) {
    if (ui.draftNote?.trim() || ui.draftChips?.length || ui.note.trim() || work.changedSelection(id, ui)) return true;
    if (ui.picks.some(Boolean) || ui.checked?.some((c) => c?.length) ||
      ui.answerDrafts?.some((d) => d?.note.trim() || d?.draftNote?.trim() || d?.draftChips?.length) ||
      ui.answerAttachments?.some((a) => a?.length)) return true;
  }
  return false;
}
