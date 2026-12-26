// The owner's lexicon. Path, in priority order (resolveLexiconPath):
//   1. SWIPEDECK_LEXICON_PATH (validated)
//   2. the legacy ~/.agents/owner-lexicon/LEXICON.md, only when that file already exists
//      (existing setups keep working with zero migration)
//   3. <data dir>/lexicon.md, i.e. ~/.swipedeck/lexicon.md (SWIPEDECK_DATA_DIR moves it)
// Plain Markdown that people and other bots read as is:
//
//   ## 知らない言葉（注を付ける・言い換える）
//   - **npm** — JavaScript の部品を配る公開の置き場 〔登録 2026-12-05 · 2 回 · 出典 ReleaseBot#93〕
//   ## もう知っている言葉（注は不要）
//   - **CI** — （言い直し待ち） 〔登録 2026-12-05 · 1 回 · 出典 手動〕
//
// Writes are atomic (temp file in the same directory + rename, mode 0600). Words and notes use
// one-line fields, the file size and entry count are capped, and the path is checked
// against the same credential denylist as media (security.ts). SANDBOX uses `path: null`
// (memory only) and never touches a file.

import { migratedPath } from "./data-dir";
import { envValue } from "./brand-env";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, normalize, sep } from "node:path";
import { cleanNote, cleanWord, LEX_NOTE_MAX, WORD_MAX } from "../shared/clarify";
import type { LexiconEntry } from "../shared/types";
import { DENIED_HOME_DIRS, resolveDataDir } from "./security";

export const LEXICON_MAX_BYTES = 512 * 1024;
export const LEXICON_MAX_ENTRIES = 500;

export const UNKNOWN_HEADING = "## 知らない言葉（注を付ける・言い換える）";
export const KNOWN_HEADING = "## もう知っている言葉（注は不要）";
export const PENDING_NOTE = "（言い直し待ち）";

export function isPendingNote(note: string): boolean {
  return note === PENDING_NOTE || note === "言い直し待ち";
}

// Keep these rules and the capture exemptions in sync with llm-wiki/scripts/lib/lint.mjs.
const SECRET_PLACEHOLDER_TOKENS = /^(?:example|redacted|placeholder|changeme|dummy|sample|test[_-]?token|your[_-]|xxx+|\*{4,}|0{16,})/i;
const SECRET_RULES: Array<{
  regex: RegExp;
  validateMatch?: (match: RegExpExecArray) => boolean;
  checkCapture?: boolean;
}> = [
  { regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  {
    regex: /\bsk-(?:proj-|live-|test-)?(?!ant-)[A-Za-z0-9_-]{20,}\b/g,
    validateMatch(match) {
      const body = match[0].replace(/^sk-(?:proj-|live-|test-)?/, "");
      return /[0-9A-Z]/.test(body);
    },
  },
  { regex: /\bhf_[A-Za-z0-9]{24,}\b/g },
  { regex: /\bxai-[A-Za-z0-9]{24,}\b/g },
  { regex: /\bglpat-[A-Za-z0-9_-]{20,}\b/g },
  { regex: /\bnpm_[A-Za-z0-9]{30,}\b/g },
  { regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g },
  { regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { regex: /\b(?:sk_live|rk_live|pk_live|whsec)_[0-9A-Za-z]{16,}\b/g },
  { regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g },
  { regex: /\bBearer\s+([A-Za-z0-9._~+/-]{24,}=*)(?=\s|$|["'`,;)\]])/gi, checkCapture: true },
  {
    regex: /(?:["']?(?:api[_-]?key|apiKey|secret[_-]?key|secretKey|access[_-]?token|accessToken|auth[_-]?token|authToken|auth[_-]?secret|authSecret|refresh[_-]?token|refreshToken|client[_-]?secret|clientSecret|private[_-]?key|privateKey)["']?\s*[:=]\s*["']?([A-Za-z0-9/_+=-]{20,})["']?)/gi,
    checkCapture: true,
  },
  {
    regex: /(?:["']?(?:password|passwd|db_pass)["']?\s*[:=]\s*["']?([^\s"'`<>]{10,})["']?)/gi,
    checkCapture: true,
  },
];

/** Match llm-wiki's NFKC duplicate key, including full-width Latin characters and spaces. */
export function lexiconWordKey(raw: string): string {
  return raw.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Detect actual credential-shaped strings while allowing ordinary security terminology. */
export function detectLexiconSecret(text: string): boolean {
  return text.split(/\r?\n/).some(lineContainsSecret);
}

function lineContainsSecret(text: string): boolean {
  for (const rule of SECRET_RULES) {
    rule.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = rule.regex.exec(text)) !== null) {
      if (rule.validateMatch && !rule.validateMatch(match)) continue;
      if (rule.checkCapture) {
        const captured = match[1] ?? "";
        if (
          SECRET_PLACEHOLDER_TOKENS.test(captured) ||
          /^[xX*_-]+$/.test(captured) ||
          /(?:example|redacted|placeholder|changeme|dummy|sample|xxxx|\*{4})/i.test(captured)
        ) continue;
      }
      return true;
    }
  }
  // Scan each candidate base64url segment once, including JWTs adjacent to other text.
  for (const [segment] of text.matchAll(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]+(?=\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-])/g)) {
    if (/eyJ[A-Za-z0-9_-]/.test(segment)) return true;
  }
  return false;
}

export const DEFAULT_PREAMBLE = [
  "# オーナーの用語辞書",
  "",
  "SWIPEDECK の「分からん」から育つ辞書です。Bot は問いを書く前にここを読みます。",
  "「知らない言葉」にある語を問いに使うときは、必ず注を付けるか平易に言い換えてください。",
  "書式: `- **言葉** — 説明 〔登録 YYYY-MM-DD · 回数 回 · 出典 Bot#番号〕`（説明が未定なら「（言い直し待ち）」）",
].join("\n");

export class LexiconError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const FORMAT_CHARS = /\p{Cf}/u;
const ENTRY_DELIMITERS = /[*〔〕]/;
const FIELD_LIMITS = { word: WORD_MAX, note: LEX_NOTE_MAX, source: WORD_MAX };
type AddWordInput = { word: unknown; note: unknown; source?: unknown };

function normalizeField(text: string): string {
  return text.normalize("NFC").trim().replace(/ +/g, " ");
}

function validateField(value: unknown, field: keyof AddWordInput): string {
  const code = `bad_${field}`;
  if (typeof value !== "string") throw new LexiconError(code, `${field} must be a string`);
  if (CONTROL_CHARS.test(value) || FORMAT_CHARS.test(value)) {
    throw new LexiconError(code, `${field} must be a single line without control characters`);
  }
  if (/[\uD800-\uDFFF]/u.test(value)) throw new LexiconError(code, `${field} must contain valid Unicode`);
  const normalized = normalizeField(value);
  const cleaned = field === "word" ? normalized.replace(/\s+/g, " ") : normalized;
  const max = FIELD_LIMITS[field];
  if (!cleaned || Array.from(cleaned).length > max) throw new LexiconError(code, `${field} must be 1..${max} characters`);
  if (field !== "source" && !/[\p{L}\p{N}]/u.test(cleaned)) {
    throw new LexiconError(code, `${field} must contain a letter or number`);
  }
  if (ENTRY_DELIMITERS.test(cleaned) || (field === "word" && cleaned.includes("—")) || (field === "source" && cleaned.includes("·"))) {
    throw new LexiconError(code, `${field} contains a disallowed delimiter`);
  }
  return cleaned;
}

/** Shared structural validation. The server separately checks for secrets before writing. */
export function validateAddWordInput(input: AddWordInput) {
  const word = validateField(input.word, "word");
  const note = validateField(input.note, "note");
  const normalizedNote = note.normalize("NFKC");
  if (isPendingNote(note) || normalizedNote === "言い直し待ち" || normalizedNote === "(言い直し待ち)") {
    throw new LexiconError("bad_note", "note must contain a plain explanation rather than a pending placeholder");
  }
  const source = input.source === undefined ? undefined : validateField(input.source, "source");
  return { word, note, source };
}

/** A source is also scanned next to the closing metadata bracket in the canonical line. */
function sourceContainsSecret(source: string): boolean {
  return detectLexiconSecret(source) || detectLexiconSecret(`${source}〕`);
}

export function defaultMcpLexiconSource(configured: string | undefined): string {
  if (configured === undefined) return "MCP";
  try {
    const source = validateField(configured, "source");
    return sourceContainsSecret(source) ? "MCP" : source;
  } catch (error) {
    if (error instanceof LexiconError) return "MCP";
    throw error;
  }
}

function fallbackLexiconSource(fallback: string): string {
  if (FORMAT_CHARS.test(fallback) || sourceContainsSecret(fallback)) return "API";
  const stripped = normalizeField(fallback.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029*〔〕·]/g, ""));
  // Check before slicing as stripping delimiters can join parts of a credential.
  const source = Array.from(stripped).slice(0, WORD_MAX).join("").trim();
  if (!source || /[\uD800-\uDFFF]/u.test(source) || sourceContainsSecret(stripped) || sourceContainsSecret(source)) return "API";
  return source;
}

function rejectLexiconSecrets(...values: string[]): void {
  if (values.some(detectLexiconSecret)) {
    throw new LexiconError("secret_detected", "lexicon entry refused: potential secret or credential detected", 400);
  }
}

/** The pre-~/.swipedeck lexicon location, still used when the file is already there. */
export function legacyLexiconPath(home = homedir()): string {
  return join(home, ".agents", "owner-lexicon", "LEXICON.md");
}

/** Default lexicon in SWIPEDECK's own data directory. */
export function defaultLexiconPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return join(resolveDataDir(env, home), "lexicon.md");
}

/** `~/…` for a path under `home` (for display: the UI and doctor never hardcode a location). */
export function formatDisplayPath(fullPath: string, home = homedir()): string {
  const h = home.replace(/[\\/]+$/, "");
  if (h && (fullPath === h || fullPath.startsWith(h + sep))) return `~${fullPath.slice(h.length)}`;
  return fullPath;
}

/**
 * Lexicon path, validated. Throws LexiconError("bad_lexicon_path").
 * Explicit path (SWIPEDECK_LEXICON_PATH) -> legacy ~/.agents/owner-lexicon/LEXICON.md if it exists ->
 * <data dir>/lexicon.md (~/.swipedeck/lexicon.md).
 */
export function resolveLexiconPath(raw?: string, home = homedir(), env: NodeJS.ProcessEnv = process.env): string {
  let p: string;
  raw ??= envValue("LEXICON_PATH", env);
  if (raw && raw.trim()) p = migratedPath(raw.trim(), home);
  else {
    const legacy = legacyLexiconPath(home);
    p = existsSync(legacy) ? legacy : defaultLexiconPath(env, home);
  }
  const bad = (why: string) => new LexiconError("bad_lexicon_path", `lexicon path refused (${why})`, 500);
  if (p.includes("\0")) throw bad("nul");
  if (!isAbsolute(p)) throw bad("not_absolute");
  if (p.split(/[\\/]/).includes("..")) throw bad("traversal");
  if (!/\.md$/i.test(p)) throw bad("not_md");
  const norm = normalize(p);
  const denied = DENIED_HOME_DIRS.map((d) => join(home, d));
  const caseInsensitive = process.platform === "win32" || process.platform === "darwin";
  const inside = (child: string, parent: string) => {
    const c = caseInsensitive ? child.toLowerCase() : child;
    const par = (caseInsensitive ? parent.toLowerCase() : parent).replace(/[\\/]+$/, "");
    return c === par || c.startsWith(par + sep);
  };
  // Check the literal path and, for the part that exists, the canonical one (symlinked parents).
  let probe = dirname(norm);
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
  let canonParent = probe;
  try {
    canonParent = realpathSync(probe);
  } catch {
    /* keep literal */
  }
  const canonDenied = denied.map((d) => {
    try {
      return realpathSync(d);
    } catch {
      return d;
    }
  });
  for (const d of [...denied, ...canonDenied]) {
    if (inside(norm, d) || inside(canonParent, d)) throw bad("denied_dir");
  }
  if (lstatSync(norm, { throwIfNoEntry: false })?.isSymbolicLink()) throw bad("symlink");
  return norm;
}

const ENTRY_RE = /^\s*[-*]\s+\*\*(.+?)\*\*\s*[—–―\-:：]\s*(.*?)\s*〔登録\s*(\d{4}-\d{2}-\d{2})\s*[·・]\s*(\d+)\s*回\s*[·・]\s*出典\s*(.*?)〕\s*$/;
const CANONICAL_ENTRY_RE = /^- \*\*(.+?)\*\* — (.+?) 〔登録 (\d{4}-\d{2}-\d{2}) · (\d+) 回(?: · 出典 (.+))?〕$/;

/** Keep canonical fields intact and retain the legacy cleaner for malformed rows. */
function storedField(raw: string | undefined, max: number): string {
  if (raw === undefined) return "";
  if (CONTROL_CHARS.test(raw) || ENTRY_DELIMITERS.test(raw) || Array.from(raw).length > max) return cleanWord(raw, max);
  return normalizeField(raw);
}

export interface ParsedLexicon {
  preamble: string;
  entries: LexiconEntry[];
}

export function parseLexicon(md: string): ParsedLexicon {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const pre: string[] = [];
  const entries: LexiconEntry[] = [];
  const seen = new Set<string>();
  let section: "pre" | "unknown" | "known" | "other" = "pre";
  for (const line of lines) {
    if (/^##\s/.test(line)) {
      section = line.includes("知らない") ? "unknown" : line.includes("知っている") ? "known" : "other";
      continue;
    }
    if (section === "pre") {
      pre.push(line);
      continue;
    }
    if (section === "other") continue;
    const canonical = CANONICAL_ENTRY_RE.exec(line);
    const m = canonical ?? ENTRY_RE.exec(line);
    if (!m) continue;
    const readField = canonical ? storedField : cleanWord;
    const word = readField(m[1], WORD_MAX);
    const key = lexiconWordKey(word);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const note = readField(m[2], LEX_NOTE_MAX);
    entries.push({
      word,
      note: isPendingNote(note) ? "" : note,
      added: m[3]!,
      count: Math.max(1, Math.min(9999, Number(m[4]) || 1)),
      source: readField(m[5], WORD_MAX) || "不明",
      known: section === "known",
    });
    if (entries.length >= LEXICON_MAX_ENTRIES) break;
  }
  const preamble = pre.join("\n").trim();
  return { preamble: preamble || DEFAULT_PREAMBLE, entries };
}

function line(e: LexiconEntry): string {
  return `- **${storedField(e.word, WORD_MAX)}** — ${storedField(e.note, LEX_NOTE_MAX) || PENDING_NOTE} 〔登録 ${e.added} · ${e.count} 回 · 出典 ${storedField(e.source, WORD_MAX) || "不明"}〕`;
}

export function formatLexicon(p: ParsedLexicon): string {
  const unknown = p.entries.filter((e) => !e.known);
  const known = p.entries.filter((e) => e.known);
  const out = [p.preamble.trim() || DEFAULT_PREAMBLE, "", UNKNOWN_HEADING, ""];
  out.push(...(unknown.length ? unknown.map(line) : ["（まだありません）"]), "", KNOWN_HEADING, "");
  out.push(...(known.length ? known.map(line) : ["（まだありません）"]));
  return out.join("\n") + "\n";
}

/** Writes `text` to `path` atomically: temp file (0600) in the same directory, then rename. */
export function atomicWrite(path: string, text: string): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new LexiconError("bad_lexicon_path", "lexicon is a symlink", 500);
  const tmp = join(dir, `.${randomBytes(6).toString("hex")}.lexicon.tmp`);
  try {
    writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

const today = (now: Date) => {
  const z = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${z(now.getMonth() + 1)}-${z(now.getDate())}`;
};

export interface LexiconMutationEvent {
  reason: string;
  lexiconPath: string;
  changed: boolean;
}

/** File-backed (path) or memory-only (path null) lexicon. All mutations are serialised. */
export class Lexicon {
  private data: ParsedLexicon = { preamble: DEFAULT_PREAMBLE, entries: [] };
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    readonly path: string | null,
    private now: () => Date = () => new Date(),
    private onMutated?: (event: LexiconMutationEvent) => void,
  ) {}

  get persistent(): boolean {
    return this.path !== null;
  }

  /** An external merge may replace the file without changing its timestamp. */
  private refresh(): void {
    if (!this.path) return;
    const st = lstatSync(this.path, { throwIfNoEntry: false });
    if (!st) {
      this.data = { preamble: DEFAULT_PREAMBLE, entries: [] };
      return;
    }
    if (st.isSymbolicLink()) throw new LexiconError("bad_lexicon_path", "lexicon is a symlink", 500);
    if (!st.isFile()) throw new LexiconError("bad_lexicon_path", "lexicon is not a file", 500);
    if (st.size > LEXICON_MAX_BYTES) throw new LexiconError("lexicon_too_large", "lexicon file is too large", 500);
    this.data = parseLexicon(readFileSync(this.path, "utf8"));
  }

  entries(): LexiconEntry[] {
    this.refresh();
    return this.data.entries.map((e) => ({ ...e }));
  }

  private find(word: string): LexiconEntry | undefined {
    const key = lexiconWordKey(word);
    return this.data.entries.find((e) => lexiconWordKey(e.word) === key);
  }

  private mutate<T>(reason: string, fn: () => T): Promise<T> {
    const run = this.chain.then(() => {
      this.refresh();
      const before = this.path && formatLexicon(this.data);
      const out = fn();
      if (!this.path) return out;
      const text = formatLexicon(this.data);
      if (text === before) return out;
      if (Buffer.byteLength(text) > LEXICON_MAX_BYTES) throw new LexiconError("lexicon_too_large", "lexicon would exceed the size limit");
      atomicWrite(this.path, text);
      try {
        this.onMutated?.({ reason, lexiconPath: this.path, changed: true });
      } catch {
        // The write is committed. Optional hooks must never invalidate it.
      }
      return out;
    });
    this.chain = run.catch(() => {});
    return run;
  }

  private word(raw: unknown): string {
    const w = cleanWord(raw);
    if (!w) throw new LexiconError("bad_word", "word is empty");
    return w;
  }

  /**
   * Strict append-only API/MCP insertion. Conflicts are read-only and preserve the owner's
   * existing state; successful writes use the normal serialized atomic mutation path.
   */
  addWord(
    input: AddWordInput,
    fallbackSource = "API",
  ): Promise<
    | { added: true; status: "added"; entry: LexiconEntry }
    | { added: false; status: "already_exists_known" | "already_exists_pending" | "already_exists_with_note"; entry: LexiconEntry }
  > {
    return this.mutate("addWord", () => {
      const { word, note, source: explicitSource } = validateAddWordInput(input);
      const source = explicitSource ?? fallbackLexiconSource(fallbackSource);
      rejectLexiconSecrets(word, note, source);

      const existing = this.find(word);
      if (existing) {
        const status = existing.known
          ? "already_exists_known"
          : !existing.note || isPendingNote(existing.note)
            ? "already_exists_pending"
            : "already_exists_with_note";
        return { added: false as const, status, entry: { ...existing } };
      }

      if (this.data.entries.length >= LEXICON_MAX_ENTRIES) {
        throw new LexiconError("lexicon_full", `lexicon has ${LEXICON_MAX_ENTRIES} words`);
      }

      const created: LexiconEntry = {
        word,
        note,
        known: false,
        added: today(this.now()),
        count: 1,
        source,
      };
      const canonicalLine = line(created);
      rejectLexiconSecrets(canonicalLine);
      if (!CANONICAL_ENTRY_RE.test(canonicalLine)) {
        throw new LexiconError("bad_word", "entry does not match the canonical lexicon format");
      }
      this.data.entries.push(created);
      return { added: true as const, status: "added" as const, entry: { ...created } };
    });
  }

  /** "分からん" words: new ones are added as 知らない, known ones move back, counts go up. */
  addUnknown(words: string[], source: string): Promise<string[]> {
    const candidates = words.map((raw) => ({ raw, word: cleanWord(raw) }));
    return this.mutate("addUnknown", () => {
      const seen = new Set<string>();
      const touched: string[] = [];
      for (const { raw, word } of candidates) {
        if (!word) continue;
        const e = this.find(raw) ?? this.find(word);
        const key = lexiconWordKey(e?.word ?? word);
        if (seen.has(key)) continue;
        seen.add(key);
        if (e) {
          e.count = Math.min(9999, e.count + 1);
          e.known = false;
        } else {
          if (this.data.entries.length >= LEXICON_MAX_ENTRIES) throw new LexiconError("lexicon_full", `lexicon has ${LEXICON_MAX_ENTRIES} words`);
          this.data.entries.push({ word, note: "", added: today(this.now()), count: 1, source: cleanWord(source) || "不明", known: false });
        }
        touched.push(word);
      }
      return touched;
    });
  }

  add(raw: string, note: string | undefined, known = false, source = "手動"): Promise<LexiconEntry> {
    return this.mutate("add", () => {
      const w = this.word(raw);
      const e = this.find(raw) ?? this.find(w);
      if (e) {
        e.known = known;
        if (note !== undefined && cleanNote(note)) e.note = cleanNote(note);
        return { ...e };
      }
      if (this.data.entries.length >= LEXICON_MAX_ENTRIES) throw new LexiconError("lexicon_full", `lexicon has ${LEXICON_MAX_ENTRIES} words`);
      const n: LexiconEntry = { word: w, note: cleanNote(note ?? ""), added: today(this.now()), count: 1, source: cleanWord(source) || "手動", known };
      this.data.entries.push(n);
      return { ...n };
    });
  }

  private edit(reason: string, raw: string, fn: (e: LexiconEntry) => void): Promise<void> {
    return this.mutate(reason, () => {
      const e = this.find(raw) ?? this.find(this.word(raw));
      if (!e) throw new LexiconError("unknown_word", "word is not in the lexicon", 404);
      fn(e);
    });
  }

  setKnown(word: string, known: boolean): Promise<void> {
    return this.edit("setKnown", word, (e) => (e.known = known));
  }

  setNote(word: string, note: string): Promise<void> {
    return this.edit("setNote", word, (e) => (e.note = cleanNote(note)));
  }

  /**
   * Fills pending (empty) notes on existing entries only.
   * Never adds new words, never overwrites non-empty notes, and never alters `known`.
   * Avoids touching disk whenever no entry would change.
   */
  backfillNotes(terms: ReadonlyArray<{ word: string; note: string }>): Promise<{ updated: string[]; skipped: string[] }> {
    const candidates: Array<{ raw: string; word: string; note: string }> = [];
    for (const t of terms) {
      const w = cleanWord(t?.word);
      if (!w) continue;
      const cleaned = cleanNote(t?.note);
      candidates.push({ raw: t.word, word: w, note: isPendingNote(cleaned) ? "" : cleaned });
    }
    if (candidates.length === 0) return Promise.resolve({ updated: [], skipped: [] });

    return this.mutate("backfillNotes", () => {
      const batch = new Map<string, { word: string; note: string; entry: LexiconEntry | undefined }>();
      for (const { raw, word, note } of candidates) {
        const entry = this.find(raw) ?? this.find(word);
        const key = lexiconWordKey(entry?.word ?? word);
        const prev = batch.get(key);
        if (!prev) batch.set(key, { word, note, entry });
        else if (!prev.note && note) prev.note = note;
      }
      const updated: string[] = [];
      const skipped: string[] = [];
      for (const { word, note, entry } of batch.values()) {
        if (!note || !entry || entry.note) {
          skipped.push(entry?.word ?? word);
          continue;
        }
        entry.note = note;
        updated.push(entry.word);
      }
      return { updated, skipped };
    });
  }

  remove(raw: string): Promise<void> {
    return this.mutate("remove", () => {
      const e = this.find(raw) ?? this.find(this.word(raw));
      if (!e) throw new LexiconError("unknown_word", "word is not in the lexicon", 404);
      this.data.entries.splice(this.data.entries.indexOf(e), 1);
    });
  }
}
