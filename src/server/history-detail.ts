// Answer history detail & card snapshot support (Item #372).
// - Builds bounded, sanitized HistoryCardSnapshot objects at answer time (Orca / Inbox / Sandbox).
// - Strips heavy snapshot bodies from list responses (`GET /api/history`) while preserving `hasDetail`.
// - Resolves `GET /api/history/:id` from: (1) saved snapshot, (2) safe read-only on-demand
//   `orca bot item show <itemNumber> --json` via non-shell Bun.spawn (for legacy Orca rows),
//   or (3) graceful `summary-only` fallback without ever crashing with 500.

import { allChoices } from "../shared/types";
import type {
  AskQuestionCard,
  Card,
  CardLink,
  ChoiceOption,
  ClarifyPayload,
  CommentPayload,
  DecisionPayload,
  HistoryCardSnapshot,
  HistoryDetailResponse,
  HistoryRecord,
  HistorySnapshotLink,
  HistorySnapshotOption,
  HistorySnapshotQuestion,
} from "../shared/types";
import { CHAT_ATTACH_MAX_COUNT, type ChatAttachment } from "../shared/agent-chat";
import { sanitizeHttpUrl } from "../shared/links";
import { composeDetail, hasStructuredFields, plainForOption, stripControlDirectives, type RawAskOption, type RawAskQuestion } from "./ask";
import { answerLabelOf, buildDecisionMessage, checkDecisionShape } from "./card-core";
import { sanitizeAttachmentList } from "./chat-attachments";
import type { HistoryStore } from "./history";
import type { GenericInbox, InboxResolution } from "./inbox";
import { parseJson, stripInlineMediaMentions, type RawEvent, type RawItemShow, type Runner } from "./orca-adapter";
import { inboxHistoryRecord } from "./providers/inbox-provider";

// ---------------------------------------------------------------------------
// Bounds & validation
// ---------------------------------------------------------------------------

export const SNAPSHOT_ORIGINAL_MAX = 16_000;
export const SNAPSHOT_PROMPT_MAX = 4_000;
export const SNAPSHOT_DONE_MEANS_MAX = 4_000;
export const SNAPSHOT_NOTE_MAX = 4_000;
export const SNAPSHOT_OPTIONS_MAX = 12;
export const SNAPSHOT_OPTION_LABEL_MAX = 300;
export const SNAPSHOT_OPTION_DESC_MAX = 1_000;
export const SNAPSHOT_QUESTIONS_MAX = 8;
export const SNAPSHOT_ANSWER_MAX = 1_000;
export const SNAPSHOT_LINKS_MAX = 10;
export const SNAPSHOT_LINK_LABEL_MAX = 200;
export const SNAPSHOT_LINK_URL_MAX = 2_000;

export const ORCA_ITEM_NUMBER_MAX = 1_000_000;
export const HISTORY_ORCA_TIMEOUT_MS = 8_000;
export const HISTORY_ORCA_CACHE_TTL_MS = 60_000;
export const HISTORY_ORCA_CACHE_MAX = 64;
const HISTORY_ORCA_MAX_PAGES = 5;

/** Valid history record id in `GET /api/history/:id` (alphanumeric start, no path traversal or whitespace). */
export const HISTORY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function isValidHistoryId(raw: unknown): raw is string {
  return typeof raw === "string" && HISTORY_ID_RE.test(raw) && !raw.includes("..");
}

/** Strict positive-integer validation before ever passing an item number to `orca bot item show`. */
export function isValidOrcaItemNumber(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n > 0 && n <= ORCA_ITEM_NUMBER_MAX;
}

// ---------------------------------------------------------------------------
// Text & snapshot sanitization
// ---------------------------------------------------------------------------

function clipText(raw: string, max: number, multiline: boolean): string {
  const s = multiline
    ? String(raw ?? "")
        .replace(/\r\n?/g, "\n")
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]+/g, " ")
        .trim()
    : String(raw ?? "")
        .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
  if (!s) return "";
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function sanitizeOption(raw: unknown): HistorySnapshotOption | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.label !== "string") return null;
  const label = clipText(r.label, SNAPSHOT_OPTION_LABEL_MAX, false);
  if (!label) return null;
  const out: HistorySnapshotOption = { label };
  if (typeof r.description === "string") {
    const desc = clipText(stripControlDirectives(r.description), SNAPSHOT_OPTION_DESC_MAX, true);
    if (desc) out.description = desc;
  }
  if (r.recommended === true) out.recommended = true;
  if (r.selected === true) out.selected = true;
  return out;
}

function sanitizeQuestion(raw: unknown): HistorySnapshotQuestion | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.ask !== "string") return null;
  const ask = clipText(r.ask, SNAPSHOT_PROMPT_MAX, false);
  if (!ask) return null;
  const out: HistorySnapshotQuestion = { ask };
  if (Array.isArray(r.options)) {
    const opts = r.options.map(sanitizeOption).filter((o): o is HistorySnapshotOption => o !== null).slice(0, SNAPSHOT_OPTIONS_MAX);
    if (opts.length) out.options = opts;
  }
  if (typeof r.answer === "string") {
    const ans = clipText(r.answer, SNAPSHOT_ANSWER_MAX, true);
    if (ans) out.answer = ans;
  }
  const atts = sanitizeAttachmentList(r.attachments);
  if (atts.length) out.attachments = atts;
  return out;
}

function sanitizeLinks(raw: unknown): HistorySnapshotLink[] {
  if (!Array.isArray(raw)) return [];
  const out: HistorySnapshotLink[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (out.length >= SNAPSHOT_LINKS_MAX) break;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const r = entry as Record<string, unknown>;
    const rawUrl = typeof r.url === "string" ? r.url : "";
    if (!rawUrl || rawUrl.length > SNAPSHOT_LINK_URL_MAX) continue;
    const safeUrl = sanitizeHttpUrl(rawUrl);
    if (!safeUrl || safeUrl.length > SNAPSHOT_LINK_URL_MAX || seen.has(safeUrl)) continue;
    seen.add(safeUrl);
    const labelRaw = typeof r.label === "string" ? r.label : typeof r.title === "string" ? r.title : safeUrl;
    const label = clipText(labelRaw, SNAPSHOT_LINK_LABEL_MAX, false) || clipText(safeUrl, SNAPSHOT_LINK_LABEL_MAX, false);
    out.push({ label, url: safeUrl });
  }
  return out;
}

/** True when a snapshot carries at least one visible detail field. */
export function hasSnapshotContent(s: HistoryCardSnapshot | null | undefined): boolean {
  if (!s) return false;
  return Boolean(
    s.question ||
      s.original ||
      s.doneMeans ||
      s.note ||
      (s.options && s.options.length > 0) ||
      (s.questions && s.questions.length > 0) ||
      (s.links && s.links.length > 0) ||
      (s.attachments && s.attachments.length > 0),
  );
}

/** Validates, sanitizes, and enforces every length/count cap on an untrusted or persisted snapshot. */
export function sanitizeSnapshot(raw: unknown): HistoryCardSnapshot | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: HistoryCardSnapshot = {};
  if (typeof r.question === "string") {
    const v = clipText(r.question, SNAPSHOT_PROMPT_MAX, true);
    if (v) out.question = v;
  }
  if (typeof r.original === "string") {
    const v = clipText(r.original, SNAPSHOT_ORIGINAL_MAX, true);
    if (v) out.original = v;
  }
  if (typeof r.doneMeans === "string") {
    const v = clipText(r.doneMeans, SNAPSHOT_DONE_MEANS_MAX, true);
    if (v) out.doneMeans = v;
  }
  if (Array.isArray(r.options)) {
    const opts = r.options.map(sanitizeOption).filter((o): o is HistorySnapshotOption => o !== null).slice(0, SNAPSHOT_OPTIONS_MAX);
    if (opts.length) out.options = opts;
  }
  if (Array.isArray(r.questions)) {
    const qs = r.questions.map(sanitizeQuestion).filter((q): q is HistorySnapshotQuestion => q !== null).slice(0, SNAPSHOT_QUESTIONS_MAX);
    if (qs.length) out.questions = qs;
  }
  const links = sanitizeLinks(r.links);
  if (links.length) out.links = links;
  if (typeof r.note === "string") {
    const v = clipText(r.note, SNAPSHOT_NOTE_MAX, true);
    if (v) out.note = v;
  }
  const maxTopAtts = Array.isArray(r.questions) && r.questions.length > 1
    ? CHAT_ATTACH_MAX_COUNT * SNAPSHOT_QUESTIONS_MAX
    : CHAT_ATTACH_MAX_COUNT;
  const attachments = sanitizeAttachmentList(r.attachments, maxTopAtts);
  if (attachments.length) out.attachments = attachments;
  return hasSnapshotContent(out) ? out : undefined;
}

/** True when `GET /api/history/:id` can likely provide snapshot or on-demand Orca detail. */
export function hasHistoryDetail(record: HistoryRecord): boolean {
  if (record.hasDetail === true) return true;
  if (hasSnapshotContent(record.snapshot)) return true;
  if (record.attachments && record.attachments.length > 0) return true;
  if (record.source === "inbox") return true;
  if (record.source === "orca" && isValidOrcaItemNumber(record.itemNumber)) return true;
  return false;
}

/** Lightweight projection for `GET /api/history`: drops heavy `snapshot` body, keeps `hasDetail`. */
export function stripHistorySnapshot(record: HistoryRecord): HistoryRecord {
  const detail = hasHistoryDetail(record);
  const { snapshot: _omit, actionEventId: _event, sentEventId: _sentEvent, ...rest } = record;
  return { ...rest, hasDetail: detail };
}

// ---------------------------------------------------------------------------
// Snapshot builders (answer-time capture)
// ---------------------------------------------------------------------------

/** Options of one card question in natural agent order (replyIndex when dynamic, else reading order). */
function orderedChoices(q: Pick<AskQuestionCard, "choices" | "more">): ChoiceOption[] {
  const list = allChoices(q.choices, q.more);
  const hasReplyIndex = list.some((c) => c.replyIndex !== null);
  if (!hasReplyIndex) return list;
  return [...list].sort((a, b) => (a.replyIndex ?? Number.MAX_SAFE_INTEGER) - (b.replyIndex ?? Number.MAX_SAFE_INTEGER));
}

function optionDescription(c: ChoiceOption): string | undefined {
  const clean = stripControlDirectives(c.detail);
  if (clean) return clean;
  if (c.plain) {
    const composed = composeDetail(c.plain);
    if (composed.trim()) return composed.trim();
  }
  return undefined;
}

function mapCardLinks(links: readonly CardLink[] | undefined): HistorySnapshotLink[] {
  if (!links?.length) return [];
  return sanitizeLinks(links.map((l) => ({ label: l.title || l.kind || l.url || "", url: l.url ?? "" })));
}

function mapChoiceToSnapshot(c: ChoiceOption, selected: boolean): HistorySnapshotOption {
  const desc = optionDescription(c);
  return {
    label: c.label,
    ...(desc ? { description: desc } : {}),
    ...(c.recommended === true ? { recommended: true } : {}),
    ...(selected ? { selected: true } : {}),
  };
}

function buildBaseCardSnapshot(card: Card, note?: string): HistoryCardSnapshot {
  const original = card.layers.original || card.body || "";
  const question = card.questions.length === 1
    ? (card.questions[0]?.prompt || card.question || card.layers.decide || "")
    : (card.layers.decide || card.question || card.questions[0]?.prompt || "");
  const links = mapCardLinks(card.links);
  const base: HistoryCardSnapshot = {};
  if (question) base.question = question;
  if (original) base.original = original;
  if (card.doneMeans) base.doneMeans = card.doneMeans;
  if (links.length) base.links = links;
  if (note) base.note = note;
  return base;
}

function buildUnselectedCardSnapshot(card: Card, note?: string): HistoryCardSnapshot | undefined {
  const snap = buildBaseCardSnapshot(card, note);
  if (card.questions.length > 1) {
    snap.questions = card.questions.slice(0, SNAPSHOT_QUESTIONS_MAX).map((q) => ({
      ask: q.prompt || card.question || card.title,
      options: orderedChoices(q).slice(0, SNAPSHOT_OPTIONS_MAX).map((c) => mapChoiceToSnapshot(c, false)),
    }));
  } else {
    const q0 = card.questions[0] ?? { choices: card.choices, more: [] };
    const opts = orderedChoices(q0).slice(0, SNAPSHOT_OPTIONS_MAX).map((c) => mapChoiceToSnapshot(c, false));
    if (opts.length) snap.options = opts;
  }
  return sanitizeSnapshot(snap);
}

/** Captures the full card snapshot + selected option(s) when the owner commits a decision. */
export function buildDecisionSnapshot(
  card: Card | null,
  payload: DecisionPayload,
  attachments?: readonly ChatAttachment[],
): HistoryCardSnapshot | undefined {
  const safeAtts = sanitizeAttachmentList(attachments, CHAT_ATTACH_MAX_COUNT * SNAPSHOT_QUESTIONS_MAX);
  if (!card) return safeAtts.length ? { attachments: safeAtts } : undefined;
  const attById = new Map(safeAtts.map((a) => [a.id, a]));
  let note = typeof payload.note === "string" ? payload.note.trim() : "";
  const selectedByQ = new Map<
    number,
    { replyIndices: Set<number>; fixedKinds: Set<string>; labels: Set<string>; answerText: string; attachments?: ChatAttachment[] }
  >();
  try {
    const cleanNote = checkDecisionShape(payload);
    note = cleanNote;
    const built = buildDecisionMessage(card, payload, cleanNote);
    for (const ans of built.answers) {
      const qAtts = (ans.attachmentIds ?? [])
        .map((id) => attById.get(id))
        .filter((x): x is ChatAttachment => !!x);
      const entry = {
        replyIndices: new Set<number>(),
        fixedKinds: new Set<string>(),
        labels: new Set<string>(),
        answerText: answerLabelOf(ans),
        ...(qAtts.length ? { attachments: qAtts } : {}),
      };
      if (ans.multi && ans.multi.length) {
        for (const m of ans.multi) {
          if (m.replyIndex !== null) entry.replyIndices.add(m.replyIndex);
          entry.labels.add(m.label);
        }
      } else if (ans.comment === undefined) {
        if (ans.choice.replyIndex !== null) entry.replyIndices.add(ans.choice.replyIndex);
        else entry.fixedKinds.add(`${ans.choice.kind}:${ans.choice.label}`);
        entry.labels.add(ans.choice.label);
      }
      selectedByQ.set(ans.q, entry);
    }
  } catch {
    /* keep base card snapshot even if payload parsing fails */
  }

  const snap = buildBaseCardSnapshot(card, note || undefined);
  if (safeAtts.length) snap.attachments = safeAtts;
  const isChosen = (qIdx: number, c: ChoiceOption): boolean => {
    const sel = selectedByQ.get(qIdx);
    if (!sel) return false;
    if (c.replyIndex !== null) return sel.replyIndices.has(c.replyIndex);
    return sel.fixedKinds.has(`${c.kind}:${c.label}`);
  };

  if (card.questions.length > 1) {
    snap.questions = card.questions.slice(0, SNAPSHOT_QUESTIONS_MAX).map((q, idx) => {
      const sel = selectedByQ.get(idx);
      const opts = orderedChoices(q).slice(0, SNAPSHOT_OPTIONS_MAX).map((c) => mapChoiceToSnapshot(c, isChosen(idx, c)));
      return {
        ask: q.prompt || card.question || card.title,
        ...(opts.length ? { options: opts } : {}),
        ...(sel?.answerText ? { answer: sel.answerText } : {}),
        ...(sel?.attachments?.length ? { attachments: sel.attachments } : {}),
      };
    });
  } else {
    const q0 = card.questions[0] ?? { choices: card.choices, more: [] };
    const opts = orderedChoices(q0).slice(0, SNAPSHOT_OPTIONS_MAX).map((c) => mapChoiceToSnapshot(c, isChosen(0, c)));
    if (opts.length) snap.options = opts;
  }
  return sanitizeSnapshot(snap);
}

/** Captures the full card snapshot when the owner requests clarification ("分からん"). */
export function buildClarifySnapshot(
  card: Card | null,
  payload: ClarifyPayload,
  request?: { note?: string },
  attachments?: readonly ChatAttachment[],
): HistoryCardSnapshot | undefined {
  const note = (request?.note ?? payload.note ?? "").trim() || undefined;
  const snap = card ? buildUnselectedCardSnapshot(card, note) : undefined;
  return attachments?.length ? sanitizeSnapshot({ ...snap, attachments }) : snap;
}

/** Captures the full card snapshot when the owner replies with a free comment. */
export function buildCommentSnapshot(
  card: Card | null,
  payload: CommentPayload,
  attachments?: readonly ChatAttachment[],
): HistoryCardSnapshot | undefined {
  const safeAtts = sanitizeAttachmentList(attachments);
  if (!card) return safeAtts.length ? { attachments: safeAtts } : undefined;
  const chips = Array.isArray(payload.chips) ? payload.chips.filter((c): c is string => typeof c === "string" && c.trim().length > 0) : [];
  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  const note = [...chips, text].filter(Boolean).join(" / ") || undefined;
  const snap = buildUnselectedCardSnapshot(card, note);
  if (!safeAtts.length) return snap;
  return sanitizeSnapshot({ ...(snap ?? {}), attachments: safeAtts });
}

/** Raw stored inbox ask subset needed to reconstruct a snapshot for legacy settled inbox items. */
export interface StoredInboxAskLike {
  title: string;
  context: string;
  decide?: string;
  doneMeans: string;
  questions: RawAskQuestion[];
  links: CardLink[];
  resolution?: InboxResolution;
}

function rawOptionDesc(o: RawAskOption): string | undefined {
  const clean = stripControlDirectives(o.detail);
  if (clean) return clean;
  if (hasStructuredFields(o)) {
    const composed = composeDetail(plainForOption(o));
    if (composed.trim()) return composed.trim();
  }
  return undefined;
}

/** Builds a bounded snapshot from a settled inbox ask (used when an older inbox.json lacks `snapshot`). */
export function buildInboxSnapshotFromStored(rec: StoredInboxAskLike): HistoryCardSnapshot | undefined {
  const res = rec.resolution;
  const answerByQ = new Map<number, { indices: Set<number>; answerText?: string; attachments?: ChatAttachment[] }>();
  const storedAnswers = Array.isArray(res?.answers) ? res.answers : [];
  for (const a of storedAnswers) {
    if (!a || typeof a !== "object") continue;
    const indices = new Set<number>();
    if (a.multi && Array.isArray(a.options)) {
      for (const idx of a.options) if (typeof idx === "number") indices.add(idx);
    } else if (typeof a.option === "number") {
      indices.add(a.option);
    }
    const qAtts = sanitizeAttachmentList(a.attachments, CHAT_ATTACH_MAX_COUNT, "/api/comment/attachment");
    const answerText =
      a.via === "comment"
        ? qAtts.length > 0 && (a.comment ?? "").trim()
          ? `[コメント] ${a.comment} (添付${qAtts.length}件)`
          : `[コメント] ${a.label}`
        : a.label;
    answerByQ.set(a.q, { indices, answerText, ...(qAtts.length ? { attachments: qAtts } : {}) });
  }

  let note: string | undefined;
  if (res?.note && res.note.trim()) note = res.note.trim();
  else if (res?.comment) {
    const parts = [...(res.comment.chips ?? []), res.comment.text ?? ""].filter((s) => s.trim());
    if (parts.length) note = parts.join(" / ");
  } else if (res?.clarify?.note) {
    note = res.clarify.note.trim() || undefined;
  }

  const snap: HistoryCardSnapshot = {};
  if (rec.context.trim()) snap.original = rec.context;
  if (rec.doneMeans.trim()) snap.doneMeans = rec.doneMeans;
  const links = mapCardLinks(rec.links);
  if (links.length) snap.links = links;
  if (note) snap.note = note;
  const answerAtts = sanitizeAttachmentList(
    storedAnswers.flatMap((a) => (Array.isArray(a?.attachments) ? a.attachments : [])),
    CHAT_ATTACH_MAX_COUNT * SNAPSHOT_QUESTIONS_MAX,
    "/api/comment/attachment",
  );
  const commentAtts = sanitizeAttachmentList(res?.comment?.attachments ?? res?.clarify?.attachments, CHAT_ATTACH_MAX_COUNT, "/api/comment/attachment");
  const mergedAtts = commentAtts.length ? commentAtts : answerAtts;
  if (mergedAtts.length) snap.attachments = mergedAtts;

  if (rec.questions.length > 1) {
    snap.question = rec.decide || rec.questions[0]?.prompt || rec.title;
    snap.questions = rec.questions.slice(0, SNAPSHOT_QUESTIONS_MAX).map((q, qIdx) => {
      const sel = answerByQ.get(qIdx);
      const opts = (q.options ?? []).slice(0, SNAPSHOT_OPTIONS_MAX).map((o, oIdx): HistorySnapshotOption => {
        const desc = rawOptionDesc(o);
        return {
          label: String(o.label ?? ""),
          ...(desc ? { description: desc } : {}),
          ...(q.recommended === oIdx ? { recommended: true } : {}),
          ...(sel?.indices.has(oIdx) ? { selected: true } : {}),
        };
      });
      return {
        ask: String(q.prompt ?? rec.title),
        ...(opts.length ? { options: opts } : {}),
        ...(sel?.answerText ? { answer: sel.answerText } : {}),
        ...(sel?.attachments?.length ? { attachments: sel.attachments } : {}),
      };
    });
  } else if (rec.questions.length === 1) {
    const q0 = rec.questions[0]!;
    const sel = answerByQ.get(0);
    snap.question = String(q0.prompt ?? rec.decide ?? rec.title);
    const opts = (q0.options ?? []).slice(0, SNAPSHOT_OPTIONS_MAX).map((o, oIdx): HistorySnapshotOption => {
      const desc = rawOptionDesc(o);
      return {
        label: String(o.label ?? ""),
        ...(desc ? { description: desc } : {}),
        ...(q0.recommended === oIdx ? { recommended: true } : {}),
        ...(sel?.indices.has(oIdx) ? { selected: true } : {}),
      };
    });
    if (opts.length) snap.options = opts;
  } else if (rec.decide) {
    snap.question = rec.decide;
  }
  return sanitizeSnapshot(snap);
}

// ---------------------------------------------------------------------------
// On-demand Orca live extraction for legacy Orca history items
// ---------------------------------------------------------------------------

function pickRelevantAskEvent(events: RawEvent[], answeredAt: number): { ev: RawEvent; index: number } | null {
  const candidates: Array<{ ev: RawEvent; index: number }> = [];
  for (let i = 0; i < events.length; i++) {
    const ev = events[i]!;
    if (Array.isArray(ev.data?.ask?.questions) && ev.data!.ask!.questions!.length > 0) {
      candidates.push({ ev, index: i });
    }
  }
  if (!candidates.length) return null;
  // Prefer the latest ask posted at or before answeredAt (if timestamps are present); else latest ask.
  let bestBefore: { ev: RawEvent; index: number } | null = null;
  for (const c of candidates) {
    if (typeof c.ev.at === "number" && Number.isFinite(c.ev.at) && c.ev.at <= answeredAt + 60_000) {
      bestBefore = c;
    }
  }
  return bestBefore ?? candidates[candidates.length - 1]!;
}

function latestBotTextBefore(events: RawEvent[], endExclusive: number): string {
  for (let i = Math.min(endExclusive - 1, events.length - 1); i >= 0; i--) {
    const ev = events[i]!;
    if (ev.actor?.kind === "owner" || ev.kind === "status") continue;
    if (typeof ev.data?.text === "string" && ev.data.text.trim()) return ev.data.text;
  }
  return "";
}

function summaryMatchesLabel(summary: string, label: string): boolean {
  const s = summary.trim();
  const l = label.trim();
  if (!s || !l) return false;
  if (s === l) return true;
  // Summary often formats as "<label> — <note>" or "<label1> / <label2>" or "<label1>, <label2>"
  const beforeNote = s.split(" — ")[0]?.trim() ?? s;
  if (beforeNote === l) return true;
  const parts = beforeNote.split(/\s*(?:\/|,)\s*/).map((p) => p.trim());
  return parts.includes(l);
}

/** Extracts a bounded HistoryCardSnapshot from an `orca bot item show --json` response. */
export function extractSnapshotFromOrcaShow(shown: RawItemShow, record: Pick<HistoryRecord, "answeredAt" | "summary" | "title">): HistoryCardSnapshot | undefined {
  const item = shown.item;
  const events = Array.isArray(shown.events) ? shown.events : [];
  const clean = (s: string | null | undefined) => stripInlineMediaMentions(String(s ?? "")).trim();

  const picked = pickRelevantAskEvent(events, record.answeredAt);
  const ask = picked?.ev.data?.ask;
  const legacy = item?.question ?? undefined;

  const original =
    clean(ask?.context) ||
    clean(picked?.ev.data?.text) ||
    clean(legacy?.text) ||
    clean(picked ? latestBotTextBefore(events, picked.index) : latestBotTextBefore(events, events.length)) ||
    clean(item?.description);

  const snap: HistoryCardSnapshot = {};
  if (original) snap.original = original;
  if (item?.doneMeans && clean(item.doneMeans)) snap.doneMeans = clean(item.doneMeans);

  const rawLinks = (item?.links ?? []).map((l) => ({
    label: String(l.title ?? l.ref ?? l.url ?? ""),
    url: String(l.url ?? l.ref ?? ""),
  }));
  const links = sanitizeLinks(rawLinks);
  if (links.length) snap.links = links;

  const askQuestions: RawAskQuestion[] = ask?.questions?.length
    ? ask.questions
    : (legacy?.decisions ?? [])
        .filter((d) => (d.replies ?? []).length > 0 || (typeof d.question === "string" && d.question.trim().length > 0))
        .map((d) => {
          const replies = d.replies ?? [];
          const recIdx = replies.findIndex((r) => r?.recommended === true);
          return {
            prompt: String(d.question ?? ""),
            options: replies.map((r) => ({
              ...(r?.label !== undefined ? { label: r.label } : {}),
              ...(r?.detail !== undefined ? { detail: r.detail } : {}),
            })),
            ...(recIdx >= 0 ? { recommended: recIdx } : {}),
          };
        });

  if (askQuestions.length > 1) {
    snap.question = String(askQuestions[0]?.prompt ?? item?.title ?? record.title ?? "");
    snap.questions = askQuestions.slice(0, SNAPSHOT_QUESTIONS_MAX).map((q) => {
      const opts = (q.options ?? []).slice(0, SNAPSHOT_OPTIONS_MAX).map((o, oIdx): HistorySnapshotOption => {
        const label = String(o.label ?? "").trim();
        const desc = rawOptionDesc(o);
        return {
          label,
          ...(desc ? { description: desc } : {}),
          ...(q.recommended === oIdx ? { recommended: true } : {}),
          ...(summaryMatchesLabel(record.summary, label) ? { selected: true } : {}),
        };
      }).filter((o) => o.label.length > 0);
      return {
        ask: String(q.prompt ?? item?.title ?? record.title ?? ""),
        ...(opts.length ? { options: opts } : {}),
      };
    });
  } else if (askQuestions.length === 1) {
    const q0 = askQuestions[0]!;
    if (q0.prompt) snap.question = String(q0.prompt);
    const opts = (q0.options ?? []).slice(0, SNAPSHOT_OPTIONS_MAX).map((o, oIdx): HistorySnapshotOption => {
      const label = String(o.label ?? "").trim();
      const desc = rawOptionDesc(o);
      return {
        label,
        ...(desc ? { description: desc } : {}),
        ...(q0.recommended === oIdx ? { recommended: true } : {}),
        ...(summaryMatchesLabel(record.summary, label) ? { selected: true } : {}),
      };
    }).filter((o) => o.label.length > 0);
    if (opts.length) snap.options = opts;
  } else if (item?.title && item.title.trim()) {
    snap.question = item.title.trim();
  }

  return sanitizeSnapshot(snap);
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
        if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
          timer.unref();
        }
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function fetchOrcaItemShow(runner: Runner, itemNumber: number, timeoutMs: number): Promise<RawItemShow | null> {
  if (!isValidOrcaItemNumber(itemNumber)) return null;
  const firstRes = await runWithTimeout(runner(["bot", "item", "show", String(itemNumber), "--json"]), timeoutMs);
  if (!firstRes || firstRes.timedOut || firstRes.code !== 0) return null;
  let first: RawItemShow;
  try {
    first = parseJson<RawItemShow>(firstRes.stdout);
  } catch {
    return null;
  }
  const events: RawEvent[] = [...(first.events ?? [])];
  let item = first.item;
  const seenCursors = new Set<string>();
  let cursor = first.nextCursor;
  let pages = 1;
  while (typeof cursor === "string" && cursor.length > 0 && !seenCursors.has(cursor) && pages < HISTORY_ORCA_MAX_PAGES) {
    seenCursors.add(cursor);
    pages++;
    const pageRes = await runWithTimeout(runner(["bot", "item", "show", String(itemNumber), "--after", cursor, "--json"]), timeoutMs);
    if (!pageRes || pageRes.timedOut || pageRes.code !== 0) break;
    try {
      const page = parseJson<RawItemShow>(pageRes.stdout);
      events.push(...(page.events ?? []));
      if (page.item) item = page.item;
      cursor = page.nextCursor;
    } catch {
      break;
    }
  }
  return { ...(item ? { item } : {}), events };
}

// ---------------------------------------------------------------------------
// HistoryDetailResolver
// ---------------------------------------------------------------------------

export interface HistoryDetailResolverOptions {
  history: HistoryStore;
  inbox?: GenericInbox | null;
  orcaRunner?: Runner | null;
  withReceipt?: (row: HistoryRecord) => HistoryRecord;
  timeoutMs?: number;
  cacheTtlMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

interface CacheEntry {
  snapshot: HistoryCardSnapshot | null;
  expiresAt: number;
}

export class HistoryDetailResolver {
  private history: HistoryStore;
  private inbox: GenericInbox | null;
  private orcaRunner: Runner | null;
  private withReceipt: (row: HistoryRecord) => HistoryRecord;
  private timeoutMs: number;
  private cacheTtlMs: number;
  private now: () => number;
  private log: (msg: string) => void;
  private orcaCache = new Map<string, CacheEntry>();

  constructor(opts: HistoryDetailResolverOptions) {
    this.history = opts.history;
    this.inbox = opts.inbox ?? null;
    this.orcaRunner = opts.orcaRunner ?? null;
    this.withReceipt = opts.withReceipt ?? ((r) => r);
    this.timeoutMs = opts.timeoutMs ?? HISTORY_ORCA_TIMEOUT_MS;
    this.cacheTtlMs = opts.cacheTtlMs ?? HISTORY_ORCA_CACHE_TTL_MS;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
  }

  private getCachedOrca(key: string): HistoryCardSnapshot | null | undefined {
    const hit = this.orcaCache.get(key);
    if (!hit) return undefined;
    if (this.now() >= hit.expiresAt) {
      this.orcaCache.delete(key);
      return undefined;
    }
    return hit.snapshot;
  }

  private setCachedOrca(key: string, snapshot: HistoryCardSnapshot | null): void {
    if (this.cacheTtlMs <= 0) return;
    if (this.orcaCache.size >= HISTORY_ORCA_CACHE_MAX) {
      const oldest = this.orcaCache.keys().next().value;
      if (oldest !== undefined) this.orcaCache.delete(oldest);
    }
    this.orcaCache.set(key, { snapshot, expiresAt: this.now() + this.cacheTtlMs });
  }

  /** Resolves full detail for one history record id, or null when no record matches. Never throws 500. */
  async resolve(id: string): Promise<HistoryDetailResponse | null> {
    if (!isValidHistoryId(id)) return null;

    // 1. Check settled inbox asks first when id is `inbox:<24 hex>`.
    if (id.startsWith("inbox:") && this.inbox) {
      const askId = id.slice("inbox:".length);
      const askView = this.inbox.get(askId);
      if (askView) {
        const row = inboxHistoryRecord(askView);
        if (row) {
          const item = stripHistorySnapshot(this.withReceipt(row));
          const snapshot = this.inbox.getHistorySnapshot(askId);
          if (snapshot && hasSnapshotContent(snapshot)) {
            return { ok: true, item: { ...item, hasDetail: true }, detailSource: "snapshot", snapshot };
          }
          return { ok: true, item: { ...item, hasDetail: false }, detailSource: "summary-only", snapshot: null };
        }
      }
    }

    // 2. Check persisted HistoryStore records (Orca / sandbox / legacy entries).
    const stored = this.history.getById(id);
    if (!stored) return null;
    const decorated = this.withReceipt(stored);
    const savedSnapshot = sanitizeSnapshot(decorated.snapshot);
    if (savedSnapshot) {
      return {
        ok: true,
        item: { ...stripHistorySnapshot(decorated), hasDetail: true },
        detailSource: "snapshot",
        snapshot: savedSnapshot,
      };
    }

    // 3. On-demand read-only Orca CLI lookup for legacy Orca items without a saved snapshot.
    if (decorated.source === "orca" && isValidOrcaItemNumber(decorated.itemNumber) && this.orcaRunner) {
      const cacheKey = `${decorated.itemNumber}:${decorated.answeredAt}:${decorated.summary}`;
      const cached = this.getCachedOrca(cacheKey);
      if (cached !== undefined) {
        return cached
          ? { ok: true, item: { ...stripHistorySnapshot(decorated), hasDetail: true }, detailSource: "orca-live", snapshot: cached }
          : { ok: true, item: { ...stripHistorySnapshot(decorated), hasDetail: false }, detailSource: "summary-only", snapshot: null };
      }
      try {
        const shown = await fetchOrcaItemShow(this.orcaRunner, decorated.itemNumber, this.timeoutMs);
        const extracted = shown ? extractSnapshotFromOrcaShow(shown, decorated) : undefined;
        if (extracted) {
          this.setCachedOrca(cacheKey, extracted);
          return {
            ok: true,
            item: { ...stripHistorySnapshot(decorated), hasDetail: true },
            detailSource: "orca-live",
            snapshot: extracted,
          };
        }
        this.setCachedOrca(cacheKey, null);
      } catch (e) {
        this.log(`[history-detail] orca live lookup failed for #${decorated.itemNumber}: ${(e as Error).message.slice(0, 120)}`);
      }
    }

    // 4. Graceful summary-only fallback (never 500).
    return {
      ok: true,
      item: { ...stripHistorySnapshot(decorated), hasDetail: false },
      detailSource: "summary-only",
      snapshot: null,
    };
  }
}
