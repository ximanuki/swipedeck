// Persistent custom quick-reply chips (localStorage, max 12 items, max 40 chars, deduplicated).
// Plain text only — callers must always render chip labels via textContent.

export const CUSTOM_CHIPS_STORAGE_KEY = "swipedeck.customChips";
export const CUSTOM_CHIPS_MAX = 12;
export const CUSTOM_CHIP_MAX_LEN = 40;

export interface CustomChipsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): CustomChipsStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Normalizes a custom chip phrase: collapses whitespace, trims, and caps at 40 characters. */
export function normalizeCustomChip(raw: string): string {
  const collapsed = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!collapsed) return "";
  return collapsed.slice(0, CUSTOM_CHIP_MAX_LEN).trim();
}

function dedupeKey(label: string): string {
  return label.toLowerCase();
}

export function loadCustomChips(storage: CustomChipsStorage | null = defaultStorage()): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(CUSTOM_CHIPS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const clean = normalizeCustomChip(item);
      if (!clean) continue;
      const k = dedupeKey(clean);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(clean);
      if (out.length >= CUSTOM_CHIPS_MAX) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCustomChips(chips: readonly string[], storage: CustomChipsStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(CUSTOM_CHIPS_STORAGE_KEY, JSON.stringify(chips.slice(0, CUSTOM_CHIPS_MAX)));
  } catch {
    /* private mode / quota */
  }
}

export interface AddCustomChipResult {
  chips: string[];
  added: boolean;
  phrase?: string;
  reason?: "empty" | "duplicate" | "limit";
}

/**
 * Adds a custom quick-reply phrase to localStorage (trimmed, <= 40 chars, deduplicated against both
 * existing custom chips and optional built-in chips, capped at 12 custom items).
 */
export function addCustomChip(
  raw: string,
  opts: { builtIn?: readonly string[]; storage?: CustomChipsStorage | null } = {},
): AddCustomChipResult {
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;
  const current = loadCustomChips(storage);
  const phrase = normalizeCustomChip(raw);
  if (!phrase) return { chips: current, added: false, reason: "empty" };
  const key = dedupeKey(phrase);
  if (current.some((c) => dedupeKey(c) === key)) {
    return { chips: current, added: false, reason: "duplicate" };
  }
  if (opts.builtIn?.some((c) => dedupeKey(normalizeCustomChip(c)) === key)) {
    return { chips: current, added: false, reason: "duplicate" };
  }
  if (current.length >= CUSTOM_CHIPS_MAX) {
    return { chips: current, added: false, reason: "limit" };
  }
  const next = [...current, phrase];
  saveCustomChips(next, storage);
  return { chips: next, added: true, phrase };
}

/** Removes a custom quick-reply phrase by case-insensitive normalized match. */
export function removeCustomChip(label: string, storage: CustomChipsStorage | null = defaultStorage()): string[] {
  const key = dedupeKey(normalizeCustomChip(label));
  const current = loadCustomChips(storage);
  const next = current.filter((c) => dedupeKey(c) !== key);
  if (next.length !== current.length) saveCustomChips(next, storage);
  return next;
}
