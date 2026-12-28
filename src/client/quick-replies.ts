// The quick replies in this browser: one copy for the comment sheet and わからん, kept the same as the server's.
// A server that keeps none (the demo, LIVE off, or one without the endpoint) leaves them to localStorage alone.

import { adoptLegacyChips, defaultQuickReplies, QUICK_REPLY_PROMPT_MAX, validateQuickReplies, visibleQuickReplies, type QuickReplies, type QuickReply } from "../shared/quick-replies";
import { ApiError, fetchQuickReplies, newRequestId, putQuickReplies } from "./api";
import { getLocale } from "./i18n";

export const QUICK_REPLIES_EVENT = "swipedeck:quick-replies";
/** Last known copy: shown before the server answers, and the only copy when the server keeps none. */
export const QUICK_REPLIES_CACHE_KEY = "swipedeck.quickReplies";
/** Where an earlier version kept the owner's phrases, as a plain list of strings. */
export const LEGACY_CHIPS_KEY = "swipedeck.customChips";

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}
function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode / quota: this page still has them */
  }
}

let current: QuickReplies | null = null;
let browserOnly = false;

export function quickRepliesState(): QuickReplies {
  if (!current) {
    const cached = validateQuickReplies(read(QUICK_REPLIES_CACHE_KEY));
    current = cached.ok ? cached.value : defaultQuickReplies();
  }
  return current;
}

/** What to show, in order, in the language on screen. */
export const quickReplies = (): QuickReply[] => visibleQuickReplies(quickRepliesState(), getLocale());

function apply(raw: unknown): void {
  const next = validateQuickReplies(raw);
  if (!next.ok) throw new Error(next.error);
  const same = JSON.stringify(next.value) === JSON.stringify(quickRepliesState());
  current = next.value;
  write(QUICK_REPLIES_CACHE_KEY, current);
  if (!same) document.dispatchEvent(new CustomEvent(QUICK_REPLIES_EVENT));
}

// One request at a time: an answer that left before a save can never undo it on screen.
let tail: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const run = tail.then(job, job);
  tail = run.catch(() => {});
  return run;
}

/** Reads the server's copy; true when there is one. */
async function pull(): Promise<boolean> {
  try {
    const res = await fetchQuickReplies();
    browserOnly = res.readOnly;
    if (!browserOnly) apply(res.quickReplies);
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 404) throw e;
    browserOnly = true;
  }
  return !browserOnly;
}

/** Phrases from the earlier version move to the server once; what does not fit waits here until there is room. */
async function adoptLegacy(): Promise<void> {
  const stored = read(LEGACY_CHIPS_KEY);
  if (!Array.isArray(stored)) return;
  const phrases = stored.filter((p): p is string => typeof p === "string" && p.length <= QUICK_REPLY_PROMPT_MAX);
  const { next, added, left } = adoptLegacyChips(quickRepliesState(), phrases, newRequestId);
  if (added) apply((await putQuickReplies(next)).quickReplies);
  if (left.length) write(LEGACY_CHIPS_KEY, left);
  else localStorage.removeItem(LEGACY_CHIPS_KEY);
}

/** Catches up with the server. Without an answer the copy on screen stays; the next event tries again. */
export function syncQuickReplies(): Promise<void> {
  return inTurn(async () => {
    try {
      if (await pull()) await adoptLegacy();
    } catch {
      /* offline */
    }
  });
}

/**
 * Saves one change. It is made on the server's newest copy, not on the one on screen, so a phone that slept through an
 * edit on the PC does not undo it. Rejects when it could not be saved; nothing on screen has changed then.
 */
export function changeQuickReplies(change: (q: QuickReplies) => QuickReplies): Promise<void> {
  return inTurn(async () => {
    if (await pull()) apply((await putQuickReplies(change(quickRepliesState()))).quickReplies);
    else apply(change(quickRepliesState()));
  });
}
