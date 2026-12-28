// The owner's quick replies on disk (<data dir>/quick-replies.json, 0600, temp file + rename), shared by every device.

import { existsSync, lstatSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { cloneQuickReplies, defaultQuickReplies, QUICK_REPLIES_MAX_BYTES, validateQuickReplies, type QuickReplies } from "../shared/quick-replies";
import { DispatchError } from "./card-core";
import { writeFileAtomic } from "./inbox";
import { checkStatePath, resolveDataDir } from "./security";

export class QuickRepliesStore {
  readonly path: string | null;
  private value = defaultQuickReplies();

  /** `path`: undefined = the data dir, null = memory only. */
  constructor(opts: { path?: string | null; log?: (msg: string) => void } = {}) {
    this.path = opts.path === null ? null : checkStatePath(opts.path ?? join(resolveDataDir(), "quick-replies.json"), "quick replies store");
    if (!this.path || !existsSync(this.path)) return;
    try {
      const st = lstatSync(this.path);
      if (st.isSymbolicLink() || !st.isFile()) throw new Error("must be a regular file");
      if (st.size > QUICK_REPLIES_MAX_BYTES) throw new Error(`exceeds ${QUICK_REPLIES_MAX_BYTES} bytes`);
      const read = validateQuickReplies(JSON.parse(readFileSync(this.path, "utf8")));
      if (!read.ok) throw new Error(read.error);
      this.value = read.value;
    } catch (e) {
      // Kept beside the new file: the next save must not write over words that only failed to read. If even that
      // fails, the server starts without this file (the caller falls back to memory).
      renameSync(this.path, `${this.path}.unreadable-${Date.now()}`);
      opts.log?.(`[quick-replies] store unreadable (${(e as Error).message.slice(0, 120)}); moved aside`);
    }
  }

  get(): QuickReplies {
    return cloneQuickReplies(this.value);
  }

  /** Replaces the document. Nothing changes, on disk or in memory, unless all of it is valid and the write succeeded. */
  set(raw: unknown): QuickReplies {
    const next = validateQuickReplies(raw);
    if (!next.ok) throw new DispatchError("bad_quick_replies", next.error, 400);
    if (this.path) {
      try {
        if (existsSync(this.path) && lstatSync(this.path).isSymbolicLink()) throw new Error("the file is a symlink");
        writeFileAtomic(this.path, JSON.stringify(next.value, null, 2) + "\n");
      } catch {
        throw new DispatchError("store_write_failed", "quick replies could not be saved", 500);
      }
    }
    this.value = next.value;
    return this.get();
  }
}
