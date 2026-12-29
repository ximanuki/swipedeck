// Pure HTTP / MCP response projection for Inbox asks (`?view=minimal|standard|full` and `?fields=...`).
// Keeps omitted-parameter responses 100% backward compatible while letting callers compress
// GET /api/inbox/asks/:id and GET /api/inbox/asks by ~90%.

import { DispatchError } from "./card-core";
import type { InboxAnswer, InboxAskView, InboxResolution } from "./inbox";
import { clarifyReasons } from "../shared/clarify";
import {
  INBOX_FIELDS_MAX,
  INBOX_PROJECTABLE_FIELDS,
  INBOX_VIEW_MODES,
  type InboxProjectableField,
  type InboxViewMode,
} from "../shared/inbox-projection";

export { INBOX_FIELDS_MAX, INBOX_PROJECTABLE_FIELDS, INBOX_VIEW_MODES, type InboxProjectableField, type InboxViewMode };

const FIELD_SET = new Set<string>(INBOX_PROJECTABLE_FIELDS);

export function parseInboxView(raw: string | null): InboxViewMode | undefined {
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!(INBOX_VIEW_MODES as readonly string[]).includes(trimmed)) {
    throw new DispatchError("bad_view", `view must be one of ${INBOX_VIEW_MODES.join(", ")}`, 400);
  }
  return trimmed as InboxViewMode;
}

export function parseInboxFields(raw: string | null): InboxProjectableField[] | undefined {
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new DispatchError("bad_fields", "fields must be a non-empty comma-separated list of field names", 400);
  }
  const parts = trimmed.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0 || parts.length > INBOX_FIELDS_MAX) {
    throw new DispatchError("bad_fields", `fields must list 1..${INBOX_FIELDS_MAX} valid field names`, 400);
  }
  const out: InboxProjectableField[] = [];
  const seen = new Set<string>();
  for (const p of parts) {
    if (!FIELD_SET.has(p)) {
      throw new DispatchError("bad_fields", `unknown field "${p.slice(0, 40)}"`, 400);
    }
    if (!seen.has(p)) {
      seen.add(p);
      out.push(p as InboxProjectableField);
    }
  }
  return out;
}

export interface CompactInboxAnswer {
  q: number;
  option: number | null;
  label: string;
  via?: "comment";
  comment?: string;
  attachments?: InboxAnswer["attachments"];
  multi?: true;
  options?: number[];
  labels?: string[];
  multiBy?: InboxAnswer["multiBy"];
  erabo?: InboxAnswer["erabo"];
}

export function compactAnswer(a: InboxAnswer): CompactInboxAnswer {
  return {
    q: a.q,
    option: a.option,
    label: a.label,
    ...(a.via ? { via: a.via } : {}),
    ...(a.comment !== undefined ? { comment: a.comment } : {}),
    ...(a.attachments?.length ? { attachments: a.attachments } : {}),
    ...(a.multi
      ? {
          multi: true as const,
          ...(a.options ? { options: a.options } : {}),
          ...(a.labels ? { labels: a.labels } : {}),
          ...(a.multiBy ? { multiBy: a.multiBy } : {}),
        }
      : {}),
    ...(a.erabo ? { erabo: a.erabo } : {}),
  };
}

/** Keeps `request`: it is the only place the small views say how to fix the question. */
function compactClarify(c: NonNullable<InboxResolution["clarify"]>) {
  return {
    reason: c.reason,
    ...(c.reasons ? { reasons: c.reasons } : {}),
    ...(c.visualStyle ? { visualStyle: c.visualStyle } : {}),
    request: c.request,
    unknownTerms: c.unknownTerms,
    note: c.note,
    ...(c.attachments?.length ? { attachments: c.attachments } : {}),
  };
}

function compactSummary(ask: InboxAskView): string | null {
  const r = ask.resolution;
  if (!r || ask.status === "pending") return null;
  let text = "";
  if (ask.status === "answered") {
    const labels = (r.answers ?? []).map((a) => a.label).filter(Boolean).join(" / ");
    text = r.note ? `${labels || r.summary} — ${r.note}` : labels || r.summary;
  } else if (ask.status === "clarify") {
    const c = r.clarify;
    text = c ? `clarify (${clarifyReasons(c).join("+")}${c.unknownTerms.length ? `: ${c.unknownTerms.join(", ")}` : ""})` : r.summary;
  } else if (ask.status === "comment") {
    const c = r.comment;
    text = [...(c?.chips ?? []), c?.text ?? ""].filter(Boolean).join(" / ") || r.summary;
  } else {
    text = r.reason === "expired" ? `expired (${r.appliedDefault?.action ?? "stop"})` : "cancelled";
  }
  const one = text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!one) return null;
  return one.length > 240 ? `${one.slice(0, 239)}…` : one;
}

function resolveField(ask: InboxAskView, field: InboxProjectableField, compact: boolean): unknown {
  const r = ask.resolution;
  switch (field) {
    case "id":
    case "askId":
      return ask.id;
    case "cardId":
      return ask.cardId;
    case "itemNumber":
      return ask.itemNumber;
    case "agent":
      return ask.agent;
    case "title":
      return ask.title;
    case "status":
      return ask.status;
    case "createdAt":
      return ask.createdAt;
    case "updatedAt":
      return ask.updatedAt;
    case "session":
      return ask.session;
    case "expiresAt":
      return ask.expiresAt;
    case "cancelOnExpiry":
      return ask.cancelOnExpiry;
    case "onTimeout":
      return ask.onTimeout;
    case "defaultAt":
      return ask.defaultAt;
    case "renotifiedAt":
      return ask.renotifiedAt;
    case "priority":
      return ask.priority;
    case "idempotencyKey":
      return ask.idempotencyKey;
    case "questions":
      return ask.questions;
    case "media":
      return ask.media;
    case "links":
      return ask.links;
    case "resolution":
      return ask.resolution;
    case "answers":
      if (!r?.answers) return undefined;
      return compact ? r.answers.map(compactAnswer) : r.answers;
    case "clarify":
      if (!r?.clarify) return undefined;
      return compact
        ? compactClarify(r.clarify)
        : r.clarify;
    case "comment":
      if (!r?.comment) return undefined;
      return compact
        ? {
            text: r.comment.text,
            chips: r.comment.chips,
            ...(r.comment.attachments?.length ? { attachments: r.comment.attachments } : {}),
            ...(r.comment.questionContext
              ? { questionContext: { index: r.comment.questionContext.index, total: r.comment.questionContext.total } }
              : {}),
          }
        : r.comment;
    case "note":
      return r ? (r.note ?? null) : undefined;
    case "held":
      return r?.held;
    case "via":
      return r?.via;
    case "reason":
      return r?.reason;
    case "appliedDefault":
      if (!r?.appliedDefault) return undefined;
      return compact
        ? {
            action: r.appliedDefault.action,
            requested: r.appliedDefault.requested,
            ...(r.appliedDefault.instead ? { instead: r.appliedDefault.instead } : {}),
          }
        : r.appliedDefault;
    case "handling":
      return r ? (r.handling ?? "action_required") : undefined;
    case "actionOutcome":
      return r?.actionOutcome && compact ? compactOutcome(r.actionOutcome) : r?.actionOutcome;
    case "wakeTriggered":
      return r?.wakeTriggered;
    case "onSelect":
      return r?.onSelect;
    case "readBackAt":
      return r ? (r.readBackAt ?? null) : undefined;
    case "answeredAt":
      return r?.answeredAt;
    case "summary":
      return r?.summary;
    case "answerSummary":
      return compactSummary(ask);
  }
}

function compactOutcome({ durationMs: _duration, ...outcome }: import("../shared/types").ActionOutcome) {
  return outcome;
}

/**
 * Projects an `InboxAskView` according to optional `view` and `fields`.
 * When both are omitted, returns the original `ask` unchanged (100% backward compatible).
 */
export function projectInboxAsk(
  ask: InboxAskView,
  opts: { view?: InboxViewMode; fields?: readonly InboxProjectableField[] } = {},
): InboxAskView | Record<string, unknown> {
  const { view, fields } = opts;
  if (!view && (!fields || fields.length === 0)) return ask;

  if (fields && fields.length > 0) {
    const compact = view === "minimal";
    const out: Record<string, unknown> = {};
    for (const f of fields) {
      const v = resolveField(ask, f, compact || (view === "standard" && f === "actionOutcome"));
      if (v !== undefined) out[f] = v;
    }
    return out;
  }

  if (view === "full") return ask;

  if (view === "standard") {
    return {
      id: ask.id,
      cardId: ask.cardId,
      itemNumber: ask.itemNumber,
      agent: ask.agent,
      title: ask.title,
      status: ask.status,
      createdAt: ask.createdAt,
      updatedAt: ask.updatedAt,
      ...(ask.session ? { session: ask.session } : {}),
      ...(typeof ask.expiresAt === "number" ? { expiresAt: ask.expiresAt } : {}),
      ...(ask.onTimeout ? { onTimeout: ask.onTimeout } : {}),
      ...(typeof ask.defaultAt === "number" ? { defaultAt: ask.defaultAt } : {}),
      ...(typeof ask.renotifiedAt === "number" ? { renotifiedAt: ask.renotifiedAt } : {}),
      ...(ask.priority ? { priority: ask.priority } : {}),
      ...(ask.idempotencyKey ? { idempotencyKey: ask.idempotencyKey } : {}),
      resolution: ask.resolution?.actionOutcome
        ? { ...ask.resolution, actionOutcome: compactOutcome(ask.resolution.actionOutcome) }
        : ask.resolution,
    };
  }

  // view === "minimal"
  const r = ask.resolution;
  if (!r || ask.status === "pending") {
    return {
      id: ask.id,
      itemNumber: ask.itemNumber,
      status: ask.status,
      ...(typeof ask.expiresAt === "number" ? { expiresAt: ask.expiresAt } : {}),
    };
  }
  return {
    id: ask.id,
    status: ask.status,
    ...(r.answers ? { answers: r.answers.map(compactAnswer) } : {}),
    ...(r.clarify ? { clarify: compactClarify(r.clarify) } : {}),
    ...(r.comment
      ? {
          comment: {
            text: r.comment.text,
            chips: r.comment.chips,
            ...(r.comment.attachments?.length ? { attachments: r.comment.attachments } : {}),
            ...(r.comment.questionContext
              ? { questionContext: { index: r.comment.questionContext.index, total: r.comment.questionContext.total } }
              : {}),
          },
        }
      : {}),
    note: r.note ?? null,
    handling: r.handling ?? "action_required",
    ...(r.actionOutcome ? { actionOutcome: compactOutcome(r.actionOutcome) } : {}),
    ...(r.wakeTriggered !== undefined ? { wakeTriggered: r.wakeTriggered } : {}),
    ...(r.onSelect ? { onSelect: r.onSelect } : {}),
    ...(r.held ? { held: true } : {}),
    ...(r.reason ? { reason: r.reason } : {}),
    ...(r.appliedDefault
      ? {
          appliedDefault: {
            action: r.appliedDefault.action,
            requested: r.appliedDefault.requested,
            ...(r.appliedDefault.instead ? { instead: r.appliedDefault.instead } : {}),
          },
        }
      : {}),
    ...(r.readBackAt != null ? { readBackAt: r.readBackAt } : {}),
    answeredAt: r.answeredAt,
  };
}
