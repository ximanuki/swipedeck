// Quick replies ("thinking lenses"): short headings that stand for a longer instruction to the agent. The owner's own
// ones come first, then the built-in ones, each of which can be hidden. One document is kept on the server and shared
// by every device; the same validation runs on the server (before a save) and in the browser (the demo has no save).

export interface QuickReply {
  id: string;
  /** What the chip says. */
  label: string;
  /** What is sent, always in full. */
  prompt: string;
}

export interface QuickReplies {
  version: 1;
  hiddenBuiltIns: string[];
  custom: QuickReply[];
}

/** `GET` / `PUT /api/quick-replies`. `readOnly`: this server keeps nothing (demo, LIVE off), so the browser does. */
export interface QuickRepliesResponse {
  ok: true;
  quickReplies: QuickReplies;
  readOnly: boolean;
}

export const QUICK_REPLIES_VERSION = 1 as const;
export const QUICK_REPLY_CUSTOM_MAX = 24;
export const QUICK_REPLY_LABEL_MAX = 32;
export const QUICK_REPLY_PROMPT_MAX = 600;
/** Characters of the instruction that stand in for a heading left blank. */
export const QUICK_REPLY_AUTO_LABEL = 18;
/** 24 instructions of 600 characters, every one of them written as a six-byte JSON escape, still fit. */
export const QUICK_REPLIES_MAX_BYTES = 128 * 1024;

type Words = Pick<QuickReply, "label" | "prompt">;

export const BUILT_IN_QUICK_REPLIES: readonly { id: string; ja: Words; en: Words }[] = [
  {
    id: "builtin:think-process",
    ja: { label: "なんでそうなったん？", prompt: "なぜこの結論・選択肢に至ったのか、経緯・原因・判断の前提と思考プロセスを掘り下げて説明して" },
    en: { label: "Why did this happen?", prompt: "Explain how we arrived here — trace the background, root cause, key assumptions, and reasoning process" },
  },
  {
    id: "builtin:drop-or-subtract",
    ja: { label: "やらない案・引き算", prompt: "本当に必要か「やらない案・引き算」も含めて考え直して" },
    en: { label: "Question & subtract", prompt: "Re-evaluate whether this is truly needed, including doing less or dropping it" },
  },
  {
    id: "builtin:blindspots",
    ja: { label: "盲点・過剰設計点検", prompt: "盲点・抜け漏れ・過剰設計がないか点検して" },
    en: { label: "Check blindspots", prompt: "Check for blindspots, gaps, or over-engineering" },
  },
  {
    id: "builtin:polish-ui-ux",
    ja: { label: "UI/UX 磨き込んで", prompt: "操作感・情報設計・余白・コントラスト・スマホ実機目線までプロ水準にUI/UXを磨き直して" },
    en: { label: "Polish UI/UX", prompt: "Refine the UI/UX to production craft — polish interaction feel, information hierarchy, spacing, contrast, and mobile usability" },
  },
  {
    id: "builtin:deeper-research",
    ja: { label: "リサーチ足りてない？", prompt: "リサーチ不足がないか、一次情報・実測・最新や競合の事例まで調べ直して出典つきで出し直して" },
    en: { label: "Need deeper research?", prompt: "Check for research gaps — re-investigate with primary sources, real measurements, and up-to-date or competitor examples, citing sources" },
  },
  {
    id: "builtin:minimal-first",
    ja: { label: "方向性OK・最小骨格で", prompt: "方向性OK・まず最小の動く形で早く見せて" },
    en: { label: "OK · minimal first", prompt: "Direction looks good — build and show the minimal working version first" },
  },
  {
    id: "builtin:report-incident",
    ja: { label: "インシデント報告して", prompt: "これインシデントとして記録・報告して" },
    en: { label: "Report as incident", prompt: "Log and report this as an incident" },
  },
];

/** The most that can be selected at once, so that a comment never loses one of them. */
export const QUICK_REPLY_SELECT_MAX = QUICK_REPLY_CUSTOM_MAX + BUILT_IN_QUICK_REPLIES.length;

const BUILT_IN_IDS = new Set(BUILT_IN_QUICK_REPLIES.map((b) => b.id));
const ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

export const isBuiltInQuickReply = (id: string): boolean => BUILT_IN_IDS.has(id);
export const defaultQuickReplies = (): QuickReplies => ({ version: QUICK_REPLIES_VERSION, hiddenBuiltIns: [], custom: [] });
export const cloneQuickReplies = (q: QuickReplies): QuickReplies => ({
  version: QUICK_REPLIES_VERSION,
  hiddenBuiltIns: [...q.hiddenBuiltIns],
  custom: q.custom.map((c) => ({ id: c.id, label: c.label, prompt: c.prompt })),
});

/** Line breaks stay; a tab becomes a space so the words around it stay apart; every other control character goes. */
export function cleanQuickReplyPrompt(raw: string): string {
  return raw.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "").trim();
}

export function cleanQuickReplyLabel(raw: string): string {
  return cleanQuickReplyPrompt(raw).replace(/\s+/g, " ");
}

function autoLabel(prompt: string): string {
  // By whole characters, so an emoji is never cut in half.
  const chars = [...cleanQuickReplyLabel(prompt)].slice(0, QUICK_REPLY_AUTO_LABEL);
  while (chars.join("").length > QUICK_REPLY_LABEL_MAX) chars.pop();
  return chars.join("").trim();
}

/** The whole document, cleaned, or the first thing wrong with it (named by the field the caller sent). */
export function validateQuickReplies(raw: unknown): { ok: true; value: QuickReplies } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad("body must be an object { version, hiddenBuiltIns, custom }");
  const { version, hiddenBuiltIns, custom } = raw as Record<string, unknown>;
  if (version !== QUICK_REPLIES_VERSION) return bad(`version must be ${QUICK_REPLIES_VERSION}`);
  if (!Array.isArray(hiddenBuiltIns)) return bad("hiddenBuiltIns must be an array");
  if (!hiddenBuiltIns.every((id): id is string => typeof id === "string" && BUILT_IN_IDS.has(id))) return bad("hiddenBuiltIns may only hold built-in ids");
  if (new Set(hiddenBuiltIns).size !== hiddenBuiltIns.length) return bad("hiddenBuiltIns must not repeat an id");
  if (!Array.isArray(custom)) return bad("custom must be an array");
  if (custom.length > QUICK_REPLY_CUSTOM_MAX) return bad(`custom exceeds ${QUICK_REPLY_CUSTOM_MAX} items`);
  const seen = new Set<string>();
  const out: QuickReply[] = [];
  for (const [i, item] of custom.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return bad(`custom[${i}] must be an object { id, label, prompt }`);
    const { id, label, prompt } = item as Record<string, unknown>;
    if (typeof id !== "string" || !ID_RE.test(id)) return bad(`custom[${i}].id must be 1-64 letters, digits or . _ : -`);
    if (id.startsWith("builtin:")) return bad(`custom[${i}].id must not start with "builtin:"`);
    if (seen.has(id)) return bad(`custom[${i}].id is used twice`);
    seen.add(id);
    if (typeof label !== "string") return bad(`custom[${i}].label must be a string`);
    if (typeof prompt !== "string") return bad(`custom[${i}].prompt must be a string`);
    const cleanLabel = cleanQuickReplyLabel(label);
    if (cleanLabel.length > QUICK_REPLY_LABEL_MAX) return bad(`custom[${i}].label exceeds ${QUICK_REPLY_LABEL_MAX} chars`);
    const cleanPrompt = cleanQuickReplyPrompt(prompt);
    if (!cleanPrompt) return bad(`custom[${i}].prompt must not be empty`);
    if (cleanPrompt.length > QUICK_REPLY_PROMPT_MAX) return bad(`custom[${i}].prompt exceeds ${QUICK_REPLY_PROMPT_MAX} chars`);
    out.push({ id, label: cleanLabel || autoLabel(cleanPrompt), prompt: cleanPrompt });
  }
  return { ok: true, value: { version: QUICK_REPLIES_VERSION, hiddenBuiltIns: [...hiddenBuiltIns], custom: out } };
}

/** What the owner sees, in order: their own first, then the built-in ones that are not hidden. */
export function visibleQuickReplies(q: QuickReplies, locale: "ja" | "en"): QuickReply[] {
  const hidden = new Set(q.hiddenBuiltIns);
  return [...q.custom, ...BUILT_IN_QUICK_REPLIES.filter((b) => !hidden.has(b.id)).map((b) => ({ id: b.id, ...b[locale] }))];
}

/** Two instructions that differ only in case or spacing are the same one. */
export const quickReplyKey = (prompt: string): string => prompt.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Takes over the phrases an earlier version kept in this browser: each becomes one of the owner's own unless the same
 * instruction is already there (theirs, or built in, in either language). `left` are those there was no room for.
 */
export function adoptLegacyChips(q: QuickReplies, legacy: readonly string[], newId: () => string): { next: QuickReplies; added: number; left: string[] } {
  const next = cloneQuickReplies(q);
  const have = new Set([...q.custom.map((c) => c.prompt), ...BUILT_IN_QUICK_REPLIES.flatMap((b) => [b.ja.prompt, b.en.prompt])].map(quickReplyKey));
  const left: string[] = [];
  let added = 0;
  for (const phrase of legacy) {
    const prompt = cleanQuickReplyPrompt(phrase);
    if (!prompt || have.has(quickReplyKey(prompt))) continue;
    if (next.custom.length >= QUICK_REPLY_CUSTOM_MAX) {
      left.push(phrase);
      continue;
    }
    have.add(quickReplyKey(prompt));
    next.custom.push({ id: newId(), label: autoLabel(prompt), prompt });
    added++;
  }
  return { next, added, left };
}
