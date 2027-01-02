import type { StagedAttachment } from "./chat-attachments";
import type { TargetSnapshot } from "./target";

export interface AttachmentDraft {
  items: StagedAttachment[];
  reselect?: boolean;
}

export function releaseItems(items: StagedAttachment[]): void {
  for (const item of items.splice(0)) {
    if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
  }
}

const cardKey = (target: TargetSnapshot) => [target.source, target.bot, target.cardId];
/** One round of asking: the same card with another ask is another round. */
const cardGen = (target: TargetSnapshot) => [target.askId, target.askEventId, target.itemNumber];

export function sameCard(a: TargetSnapshot, b: TargetSnapshot): boolean {
  return JSON.stringify(cardKey(a)) === JSON.stringify(cardKey(b));
}

export function sameRound(a: TargetSnapshot, b: TargetSnapshot): boolean {
  return sameCard(a, b) && JSON.stringify(cardGen(a)) === JSON.stringify(cardGen(b));
}

export function sameQuestion(a: TargetSnapshot, b: TargetSnapshot): boolean {
  return sameRound(a, b) && a.question?.index === b.question?.index && a.question?.prompt === b.question?.prompt;
}

/** Keep the same array while uploads settle, even when a different card is being edited. */
export class DraftAttachments {
  private slots = new Map<string, { round: string; draft: AttachmentDraft }>();

  private key(target: TargetSnapshot, mode: string): string {
    return JSON.stringify([...cardKey(target), mode, target.question?.index]);
  }

  private round(target: TargetSnapshot): string {
    return JSON.stringify([...cardGen(target), target.question?.prompt]);
  }

  keep(target: TargetSnapshot, mode: string, draft: AttachmentDraft): void {
    const key = this.key(target, mode);
    const old = this.slots.get(key);
    if (old && old.draft !== draft) releaseItems(old.draft.items);
    this.slots.set(key, { round: this.round(target), draft });
  }

  take(target: TargetSnapshot, mode: string): AttachmentDraft | undefined {
    const key = this.key(target, mode);
    const slot = this.slots.get(key);
    if (!slot) return;
    this.slots.delete(key);
    if (slot.round !== this.round(target)) {
      releaseItems(slot.draft.items);
      return { items: [], reselect: true };
    }
    return slot.draft;
  }

  hasStaged(): boolean {
    return Array.from(this.slots.values()).some(({ draft }) => draft.items.length > 0);
  }
}

/**
 * Drafts waiting for their question, one for each question of each round, so two rounds never overwrite each other.
 * A draft owns its files: it leaves through `take` with them, or `drop` releases them.
 */
export class QuestionDrafts<T extends { files?: AttachmentDraft }> {
  private slots = new Map<string, { target: TargetSnapshot; draft: T }>();

  private key(target: TargetSnapshot): string {
    return JSON.stringify([cardKey(target), cardGen(target), target.question?.index]);
  }

  keep(target: TargetSnapshot, draft: T): void {
    const old = this.slots.get(this.key(target))?.draft;
    if (old?.files && old.files !== draft.files) releaseItems(old.files.items);
    this.slots.set(this.key(target), { target, draft });
  }

  /** One written for other words of the same question is no longer wanted by anyone. */
  take(target: TargetSnapshot): T | undefined {
    const slot = this.slots.get(this.key(target));
    if (slot && !sameQuestion(slot.target, target)) this.drop((t) => t === slot.target);
    else if (slot && this.slots.delete(this.key(target))) return slot.draft;
  }

  drop(which: (target: TargetSnapshot) => boolean): void {
    for (const [key, { target, draft }] of [...this.slots]) {
      if (!which(target)) continue;
      this.slots.delete(key);
      releaseItems(draft.files?.items ?? []);
    }
  }

  some(which: (target: TargetSnapshot, draft: T) => boolean): boolean {
    return [...this.slots.values()].some(({ target, draft }) => which(target, draft));
  }
}

/** A network or session failure is not evidence that this particular upload expired. */
export async function invalidAttachments(
  items: readonly StagedAttachment[],
  request = fetch,
  onNetworkError?: () => void,
): Promise<StagedAttachment[]> {
  const results = await Promise.all(items.map(async (item) => {
    if (item.status !== "ready") return;
    const id = item.attachment?.id;
    if (!id || !/^[a-f0-9]{32}$/.test(id)) return item;
    try {
      const response = await request("/api/comment/attachment/" + id, {
        method: "HEAD", signal: AbortSignal.timeout(5000), credentials: "same-origin", cache: "no-store", redirect: "error",
      });
      if ([400, 404, 410, 413, 415].includes(response.status)) return item;
    } catch {
      // A timed-out check must not remove the attachment or authorize a pending send.
      onNetworkError?.();
    }
  }));
  return results.filter((item) => item !== undefined);
}
