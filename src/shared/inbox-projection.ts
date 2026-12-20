// Shared constants and types for HTTP / MCP Inbox response projection (`view` / `fields`).
// Zero runtime imports so server, MCP, and client modules can import safely without circular deps.

export type InboxViewMode = "minimal" | "standard" | "full";
export const INBOX_VIEW_MODES: readonly InboxViewMode[] = ["minimal", "standard", "full"];

export const INBOX_PROJECTABLE_FIELDS = [
  "id",
  "askId",
  "cardId",
  "itemNumber",
  "agent",
  "title",
  "status",
  "createdAt",
  "updatedAt",
  "session",
  "expiresAt",
  "cancelOnExpiry",
  "onTimeout",
  "defaultAt",
  "renotifiedAt",
  "priority",
  "idempotencyKey",
  "questions",
  "media",
  "links",
  "resolution",
  "answers",
  "clarify",
  "comment",
  "note",
  "held",
  "via",
  "reason",
  "appliedDefault",
  "handling",
  "actionOutcome",
  "wakeTriggered",
  "onSelect",
  "readBackAt",
  "answeredAt",
  "summary",
  "answerSummary",
] as const;

export type InboxProjectableField = (typeof INBOX_PROJECTABLE_FIELDS)[number];

export const INBOX_FIELDS_MAX = 32;
