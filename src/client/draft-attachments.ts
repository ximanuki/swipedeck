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

/** Keep the same array while uploads settle, even when a different card is being edited. */
export class DraftAttachments {
  private slots = new Map<string, { round: string; draft: AttachmentDraft }>();

  private key(target: TargetSnapshot, mode: string): string {
    return JSON.stringify([target.source, target.bot, target.cardId, mode, target.question?.index]);
  }

  private round(target: TargetSnapshot): string {
    return JSON.stringify([target.askId, target.askEventId, target.itemNumber, target.question?.prompt]);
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
