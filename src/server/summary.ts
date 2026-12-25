// Unified lightweight summary builder for `GET /api/summary`.
// Consumed by the Android app (notifications / widget) and the Web UI live monitor.

import type {
  Card,
  SummaryActiveWork,
  SummaryCardSource,
  SummaryChat,
  SummaryChatItem,
  SummaryPending,
  SummaryPendingCard,
  SummaryResponse,
  SummaryTopCard,
} from "../shared/types";
import { buildSandboxDeck } from "./sandbox-deck";

export const SUMMARY_TOP_CARDS_MAX = 5;
export const SUMMARY_ACTIVE_WORK_MAX = 8;
export const SUMMARY_ASK_MAX = 120;
export const SUMMARY_URGENT_WINDOW_MS = 60_000;
/**
 * Size limit of the `pending` list. Android apps, v0.5.0 and v0.6.0 included, read at most 128 KiB of
 * this response and drop a longer one, notifications with it; half is left for everything else.
 */
export const SUMMARY_PENDING_MAX_BYTES = 64 * 1024;
/**
 * Bounds on `GET /api/summary` `chat.channels`. Keeping `chat.channels` within 32 items and 16 KiB
 * preserves `pending`'s 64 KiB budget and leaves >= 48 KiB headroom inside Android's 128 KiB limit.
 */
export const SUMMARY_CHAT_CHANNELS_MAX = 32;
export const SUMMARY_CHAT_MAX_BYTES = 16 * 1024;

/** Synthetic active-work entries returned in demo mode using existing demo bots. */
export const DEMO_ACTIVE_WORK: readonly SummaryActiveWork[] = [
  {
    bot: "BuildBot",
    itemNumber: 42,
    title: "CI テスト実行・クライアントバンドル検証",
    status: "running",
    detail: "ユニットテストと型チェックを実行中",
  },
  {
    bot: "ReleaseBot",
    itemNumber: 94,
    title: "v0.2.1 パッチノート下書き作成",
    status: "in_progress",
    detail: "変更履歴とチェックサムを集計中",
  },
];

/** Strips raw Markdown syntax and collapses newlines/whitespace into clean single-paragraph plain text. */
export function stripMarkdownToPlainText(raw: string): string {
  return String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/^[ \t]*(?:```+|~~~+)[^\n]*$/gm, " ")
    .replace(/^[ \t]*(?:>[ \t]*)+/gm, "")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*[-*+][ \t]+(?:\[[ xX]\][ \t]+)?/gm, "")
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|\/)[^)\s]+\)/g, "$1")
    .replace(/\*\*|__/g, "")
    .replace(/`+/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Lock-screen stand-ins for content that must not be shown as text (#411). */
export const NOTIFY_CODE_PLACEHOLDER = "（コード）";
export const NOTIFY_IMAGE_PLACEHOLDER = "（画像）";

/**
 * `[text](` / `![alt](` / `[text][ref]` / `![alt][ref]`. The bracketed part may run over single line
 * breaks (not a blank line), as in a paragraph.
 */
const LINK_START = /(!?)\[((?:[^[\]\n]|\n(?![ \t]*\n))*)\](?:(\()|\[[^\]\n]*\])/g;

/**
 * Index just past a link destination whose `(` is at `open`: an optional `<…>`, then up to the `)`
 * that balances it at any depth (backslash escapes skipped). One that never closes ends at the line
 * break, so its address is still removed.
 */
function destinationEnd(text: string, open: number): number {
  let i = open + 1;
  if (text[i] === "<") {
    const close = text.indexOf(">", i);
    const lineEnd = text.indexOf("\n", i);
    if (close !== -1 && (lineEnd === -1 || close < lineEnd)) i = close + 1;
  }
  let depth = 1;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === "\n") return i;
    if (c === "\\") i += 1;
    else if (c === "(") depth += 1;
    else if (c === ")" && --depth === 0) return i + 1;
  }
  return text.length;
}

/** One left-to-right pass: images become `（画像）`, links keep their text. */
function linkPass(text: string): string {
  let out = "";
  let last = 0;
  LINK_START.lastIndex = 0;
  for (let m = LINK_START.exec(text); m; m = LINK_START.exec(text)) {
    const end = m[3] ? destinationEnd(text, m.index + m[0].length - 1) : m.index + m[0].length;
    out += text.slice(last, m.index) + (m[1] ? ` ${NOTIFY_IMAGE_PLACEHOLDER} ` : m[2]);
    last = end;
    LINK_START.lastIndex = end;
  }
  return last === 0 ? text : out + text.slice(last);
}

/**
 * Links and images without their addresses. Two passes cover the nesting Markdown actually uses (a
 * link around an image, as in badges); any `](…)` still left after that — deeper, deliberately odd
 * nesting — loses its destination in one linear sweep, so no address survives and the work stays
 * proportional to the text (EVAL_411_PR3_R2 R-2).
 */
function withoutLinks(text: string): string {
  const linked = linkPass(linkPass(text));
  let out = "";
  let last = 0;
  for (let i = linked.indexOf("]("); i !== -1; i = linked.indexOf("](", last)) {
    out += linked.slice(last, i + 1);
    last = destinationEnd(linked, i + 1);
  }
  return out + linked.slice(last);
}

/** An HTML start tag whose quoted attribute values may contain `>`; unterminated runs to the end. */
const TAG_REST = String.raw`(?:"[^"]*"|'[^']*'|[^'">])*(?:>|(?![\s\S]))`;

/**
 * Plain text for a notification excerpt (a reply's opening on a lock screen, #411). Stricter than
 * `stripMarkdownToPlainText`: code (fenced, indented, or `<pre>`) can hold settings or secrets, so its
 * contents become `（コード）`; an image can carry a signed URL, so it becomes `（画像）`; links keep
 * their text only and reference definitions (`[x]: URL`) go; emphasis marks, HTML tags and table rules
 * go. Inline code keeps its text. When the shape is unclear it hides more rather than less.
 * The result still goes through `clipNotifyText` (control, bidi and zero-width characters, length).
 */
export function notifyPlainText(raw: string): string {
  const blocks = String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    // Quote and list markers first, so a fence or indented code inside `> ` or `- ` is still code.
    .replace(/^(?:[ \t]{0,3}(?:>[ \t]?|(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?))+/gm, "")
    // Fenced code (``` or ~~~, any length), also when the closing fence is missing.
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:\n[ \t]*\1[`~]*[ \t]*(?=\n|(?![\s\S]))|(?![\s\S]))|(?![\s\S]))/gm, ` ${NOTIFY_CODE_PLACEHOLDER} `)
    // Indented code: lines indented 4+ spaces (or a tab) at the start or after a blank line.
    .replace(/(^|\n[ \t]*\n)(?: {4}|\t)[^\n]*(?:\n(?:(?: {4}|\t)[^\n]*|[ \t]*(?=\n)))*/g, `$1 ${NOTIFY_CODE_PLACEHOLDER} `)
    .replace(new RegExp(String.raw`<pre\b${TAG_REST}[\s\S]*?(?:<\/pre\s*>|(?![\s\S]))`, "gi"), ` ${NOTIFY_CODE_PLACEHOLDER} `)
    // Reference definitions (`[x]: https://…`, the address possibly on the next line) go.
    .replace(/^[ \t]{0,3}\[[^\]\n]+\]:(?:[ \t]*\n[^\n]*|[^\n]*)/gm, " ");
  // Images (Markdown inline / reference) become （画像）; links keep their text.
  return withoutLinks(blocks)
    .replace(/!\[[^\]\n]*\]/g, ` ${NOTIFY_IMAGE_PLACEHOLDER} `)
    .replace(new RegExp(String.raw`<img\b${TAG_REST}`, "gi"), ` ${NOTIFY_IMAGE_PLACEHOLDER} `)
    // Autolinks keep the address.
    .replace(/<((?:https?|mailto):[^>\s]+)>/gi, "$1")
    // HTML tags (the text between them stays).
    .replace(/<\/?[A-Za-z][\w-]*(?:\s(?:"[^"]*"|'[^']*'|[^'"<>])*)?\/?>/g, " ")
    // Tables: separator rows go, cell rules become spaces.
    .replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)+\|?[ \t]*$/gm, " ")
    .replace(/^[ \t]*\|/gm, "")
    .replace(/\|[ \t]*$/gm, "")
    .replace(/[ \t]*\|[ \t]*/g, " ")
    .replace(/^[ \t]*(?:>[ \t]*)+/gm, "")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, "")
    .replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, " ")
    // Emphasis and strike-through (marks only).
    .replace(/\*\*|__|~~/g, "")
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, "$1$2")
    .replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, "$1$2")
    .replace(/`+/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Plain single-paragraph active-work summary text clipped cleanly to at most `max` characters. */
export function cleanActiveWorkText(raw: string, max = SUMMARY_ASK_MAX): string {
  const clean = stripMarkdownToPlainText(raw);
  if (clean.length <= max) return clean;
  return max <= 1 ? clean.slice(0, max) : `${clean.slice(0, max - 1)}…`;
}

/** Single-line text clipped cleanly to at most `max` characters. */
export function clipSummaryAsk(raw: string, max = SUMMARY_ASK_MAX): string {
  const clean = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= max) return clean;
  return max <= 1 ? clean.slice(0, max) : `${clean.slice(0, max - 1)}…`;
}

export function cardSummarySource(card: Card, demo = false): SummaryCardSource {
  if (demo || card.source === "sandbox" || card.id.startsWith("sandbox:")) return "demo";
  if (card.id.startsWith("inbox:")) return "inbox";
  return "orca";
}

export function isCardUrgent(card: Card, serverTime: number): boolean {
  if (card.priority === "high") return true;
  if (card.risk?.irreversible === true) return true;
  if (typeof card.expiresAt === "number" && Number.isFinite(card.expiresAt)) {
    return card.expiresAt - serverTime <= SUMMARY_URGENT_WINDOW_MS;
  }
  return false;
}

export function toSummaryTopCard(
  card: Card,
  serverTime: number,
  opts: { demo?: boolean; updatedAt?: number; showPreview?: boolean } = {},
): SummaryTopCard {
  const showPreview = opts.showPreview !== false;
  const askText = card.layers?.decide || card.question || card.gist || card.title;
  const expiresAt = typeof card.expiresAt === "number" && Number.isFinite(card.expiresAt) ? card.expiresAt : null;
  const updatedAt = typeof opts.updatedAt === "number" && Number.isFinite(opts.updatedAt) ? opts.updatedAt : serverTime;
  return {
    id: card.id,
    source: cardSummarySource(card, opts.demo),
    bot: card.botName,
    title: showPreview ? clipSummaryAsk(card.title, 200) : "",
    ask: showPreview ? clipSummaryAsk(askText, SUMMARY_ASK_MAX) : "",
    irreversible: card.risk?.irreversible === true,
    expiresAt,
    updatedAt,
  };
}

/**
 * The ids of all pending cards, each with its text while there is room. Room is given out from the end
 * of the queue, where new inbox cards arrive, so the oldest cards are the first to go without text.
 */
export function buildSummaryPending(cards: readonly Card[], opts: { complete?: boolean; showPreview?: boolean } = {}): SummaryPending {
  const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), "utf8") + 1;
  const kept: { card: Card; entry: SummaryPendingCard }[] = [];
  let room = SUMMARY_PENDING_MAX_BYTES;
  for (let i = cards.length - 1; i >= 0; i--) {
    const card = cards[i]!;
    const entry: SummaryPendingCard = {
      id: card.id,
      bot: card.botName,
      ...(card.risk?.irreversible === true ? { irreversible: true as const } : {}),
      ...(typeof card.expiresAt === "number" && Number.isFinite(card.expiresAt) ? { expiresAt: card.expiresAt } : {}),
    };
    room -= bytes(entry);
    if (room < 0) break;
    kept.push({ card, entry });
  }
  const complete = opts.complete !== false && kept.length === cards.length;
  if (opts.showPreview !== false) {
    for (const { card, entry } of kept) {
      const { title, ask } = toSummaryTopCard(card, 0);
      room -= bytes({ title, ask });
      if (room < 0) break;
      Object.assign(entry, { title, ask });
    }
  }
  return { cards: kept.map((k) => k.entry).reverse(), complete };
}

export interface SummaryChatCandidate {
  agent: string;
  channelKey: string;
  at: number;
  unreadCount: number;
  channelLabel?: string;
  text?: string;
}

/** Tolerance for same-millisecond monotonic `+1 ms` chat timestamps before treating a reply as future-dated. */
export const SUMMARY_CHAT_FUTURE_TOLERANCE_MS = 1_000;

/**
 * Orders summary chat timestamps so non-future replies (`at <= serverTime + tolerance`) precede
 * future-dated replies (`at > serverTime + tolerance`) left over from a clock rollback, newest-first
 * within each group. Under normal monotonic clocks every reply stays within tolerance, leaving the
 * ordering unchanged.
 */
export function compareSummaryChatAt(aAt: number, bAt: number, serverTime: number): number {
  const cutoff = serverTime > 0 ? serverTime + SUMMARY_CHAT_FUTURE_TOLERANCE_MS : 0;
  const aFuture = cutoff > 0 && aAt > cutoff;
  const bFuture = cutoff > 0 && bAt > cutoff;
  if (aFuture !== bFuture) return aFuture ? 1 : -1;
  return bAt - aAt;
}

/**
 * Builds the `GET /api/summary` `chat` block within `maxChannels` and `maxBytes`.
 * Keeps skeletons (`agent`, `channelKey`, `at`) for up to `maxChannels` newest channels first,
 * then adds `channelLabel` before `text` when `showPreview` is on so tight payloads shed `text`
 * first, then `channelLabel`, before dropping channels.
 */
export function buildSummaryChat(
  candidates: readonly SummaryChatCandidate[],
  opts: { showPreview?: boolean; maxChannels?: number; maxBytes?: number } = {},
): SummaryChat {
  if (candidates.length === 0) return { totalUnread: 0, latest: null };
  const maxChannels = opts.maxChannels ?? SUMMARY_CHAT_CHANNELS_MAX;
  const maxBytes = opts.maxBytes ?? SUMMARY_CHAT_MAX_BYTES;
  const byteLen = (v: unknown) => Buffer.byteLength(JSON.stringify(v), "utf8");
  let totalUnread = 0;
  for (const c of candidates) totalUnread += c.unreadCount;

  const kept: { cand: SummaryChatCandidate; entry: SummaryChatItem }[] = [];
  let room = maxBytes - 2; // '[' + ']'
  for (const cand of candidates) {
    if (kept.length >= maxChannels) break;
    const entry: SummaryChatItem = { agent: cand.agent, channelKey: cand.channelKey, at: cand.at };
    const size = byteLen(entry) + (kept.length > 0 ? 1 : 0);
    if (kept.length > 0 && room - size < 0) break;
    room -= size;
    kept.push({ cand, entry });
  }

  if (opts.showPreview !== false) {
    let allLabelsFit = true;
    for (const { cand, entry } of kept) {
      if (!cand.channelLabel) continue;
      const before = byteLen(entry);
      entry.channelLabel = cand.channelLabel;
      const delta = byteLen(entry) - before;
      if (delta > room) {
        delete entry.channelLabel;
        allLabelsFit = false;
        break;
      }
      room -= delta;
    }
    if (allLabelsFit) {
      for (const { cand, entry } of kept) {
        if (!cand.text) continue;
        const before = byteLen(entry);
        entry.text = cand.text;
        const delta = byteLen(entry) - before;
        if (delta > room) {
          delete entry.text;
          break;
        }
        room -= delta;
      }
    }
  }

  const channels = kept.map((k) => k.entry);
  const complete = channels.length === candidates.length;
  const overflowLatestAt = complete ? undefined : candidates[channels.length]!.at;
  return {
    totalUnread,
    totalChannels: candidates.length,
    latest: channels[0]!,
    channels,
    complete,
    ...(overflowLatestAt !== undefined ? { overflowLatestAt } : {}),
  };
}

export interface BuildSummaryOptions {
  cards: readonly Card[];
  /** False when a card source did not answer, so `cards` may lack some that are still pending. */
  complete?: boolean;
  activeWork?: readonly SummaryActiveWork[];
  serverTime?: number;
  demo?: boolean;
  /** Q6: when false, mask `topCards[].title` and `topCards[].ask` to empty strings for lock-screen privacy (`pending` leaves them out). */
  showPreview?: boolean;
  /** Optional map of `card.id -> updatedAt` (e.g. from GenericInbox). */
  updatedAtByCardId?: ReadonlyMap<string, number>;
}

/** Pure builder producing the exact `GET /api/summary` contract. */
export function buildSummary(opts: BuildSummaryOptions): SummaryResponse {
  const serverTime = opts.serverTime ?? Date.now();
  const demo = opts.demo === true;
  const showPreview = opts.showPreview !== false;
  let urgentCount = 0;
  for (const card of opts.cards) {
    if (isCardUrgent(card, serverTime)) urgentCount++;
  }
  const topCards = opts.cards.slice(0, SUMMARY_TOP_CARDS_MAX).map((card) =>
    toSummaryTopCard(card, serverTime, {
      demo,
      showPreview,
      updatedAt: opts.updatedAtByCardId?.get(card.id),
    }),
  );
  const activeWork = (opts.activeWork ?? []).slice(0, SUMMARY_ACTIVE_WORK_MAX).map((item) => {
    const next: SummaryActiveWork = { ...item };
    if (typeof item.detail === "string") {
      const normalized = cleanActiveWorkText(item.detail, SUMMARY_ASK_MAX);
      if (normalized) next.detail = normalized;
      else delete next.detail;
    }
    return next;
  });
  return {
    ok: true,
    pendingCount: opts.cards.length,
    urgentCount,
    topCards,
    pending: buildSummaryPending(opts.cards, { complete: opts.complete, showPreview }),
    activeWork,
    serverTime,
  };
}

/** Demo summary built from the synthetic sandbox deck + 2 active work entries (`BuildBot`, `ReleaseBot`). */
export function buildDemoSummary(serverTime = Date.now(), cards: readonly Card[] = buildSandboxDeck()): SummaryResponse {
  return buildSummary({
    cards,
    activeWork: DEMO_ACTIVE_WORK,
    serverTime,
    demo: true,
  });
}
